import fs from 'node:fs';
import path from 'node:path';
import { analyzeDrizzleSchema } from './analyzers/drizzle.js';
import { analyzeLaravelMigration } from './analyzers/laravel.js';
import { analyzePrismaSchema, parsePrismaSnapshot } from './analyzers/prisma.js';
import { analyzeSql, parseSqlSnapshot } from './analyzers/sql.js';
import type { AuditOptions, AuditReport, Dialect, Finding, ProjectSummary } from './types.js';

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'vendor',
  '.next',
  'coverage',
  '.turbo',
]);

function isCandidateSchemaFile(fullPath: string): boolean {
  const lower = fullPath.replace(/\\/g, '/').toLowerCase();
  if (lower.endsWith('.sql')) return true;
  if (lower.endsWith('.prisma')) return true;
  if (lower.endsWith('.php') && (lower.includes('/migrations/') || lower.includes('migration'))) {
    return true;
  }
  if (
    (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.js')) &&
    !lower.endsWith('.test.ts') &&
    !lower.endsWith('.spec.ts') &&
    !lower.endsWith('.d.ts')
  ) {
    try {
      const head = fs.readFileSync(fullPath, 'utf8').slice(0, 4096);
      return /\b(?:pgTable|mysqlTable|sqliteTable)\s*\(/.test(head);
    } catch {
      return false;
    }
  }
  return false;
}

export function discoverSchemaFiles(rootDir: string): string[] {
  const resolved = path.resolve(rootDir);
  if (!fs.existsSync(resolved)) return [];

  const stat = fs.statSync(resolved);
  if (stat.isFile()) {
    return [resolved];
  }

  const results: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          walk(path.join(dir, entry.name));
        }
      } else if (entry.isFile()) {
        const full = path.join(dir, entry.name);
        if (isCandidateSchemaFile(full)) {
          results.push(full);
        }
      }
    }
  };

  walk(resolved);
  return results.sort();
}

function classifyFileDialect(filePath: string, content: string, requested?: Dialect): Dialect {
  if (requested && requested !== 'auto') return requested;
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.prisma')) return 'prisma';
  if (lower.endsWith('.php')) return 'laravel';
  if (lower.endsWith('.sql')) return 'auto';
  if (/\b(?:pgTable|mysqlTable|sqliteTable)\s*\(/.test(content)) return 'drizzle';
  return 'auto';
}

export function auditProject(options: AuditOptions = {}): AuditReport {
  const start = Date.now();
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const requestedDialect = options.dialect ?? 'auto';
  const strict = Boolean(options.strict);
  const ignoredRules = new Set((options.ignoreRules ?? []).map((r) => r.trim().toUpperCase()));

  const targets =
    options.paths && options.paths.length > 0
      ? options.paths.flatMap((p) => discoverSchemaFiles(path.resolve(cwd, p)))
      : discoverSchemaFiles(cwd);

  const uniqueFiles = Array.from(new Set(targets));
  const findings: Finding[] = [];
  const dialectsSet = new Set<Dialect>();

  for (const absFile of uniqueFiles) {
    let content = '';
    try {
      content = fs.readFileSync(absFile, 'utf8');
    } catch {
      continue;
    }

    const relFile = path.relative(cwd, absFile).replace(/\\/g, '/') || path.basename(absFile);
    const kind = classifyFileDialect(absFile, content, requestedDialect);

    let fileFindings: Finding[] = [];
    if (kind === 'prisma') {
      fileFindings = analyzePrismaSchema(content, relFile);
      dialectsSet.add('prisma');
    } else if (kind === 'laravel') {
      fileFindings = analyzeLaravelMigration(content, relFile);
      dialectsSet.add('laravel');
    } else if (kind === 'drizzle') {
      fileFindings = analyzeDrizzleSchema(content, relFile);
      dialectsSet.add('drizzle');
    } else {
      fileFindings = analyzeSql(content, relFile, requestedDialect);
      for (const f of fileFindings) {
        if (f.dialect) dialectsSet.add(f.dialect);
      }
      if (fileFindings.length === 0 && absFile.toLowerCase().endsWith('.sql')) {
        dialectsSet.add(requestedDialect === 'auto' ? 'postgres' : requestedDialect);
      }
    }

    for (const f of fileFindings) {
      if (!ignoredRules.has(f.ruleId.toUpperCase())) {
        findings.push(f);
      }
    }
  }

  const summary = {
    errors: findings.filter((f) => f.severity === 'error').length,
    warnings: findings.filter((f) => f.severity === 'warning').length,
    infos: findings.filter((f) => f.severity === 'info').length,
  };

  const passed = summary.errors === 0 && (!strict || summary.warnings === 0);

  return {
    passed,
    filesScanned: uniqueFiles.length,
    findings,
    summary,
    dialectsDetected: Array.from(dialectsSet),
    durationMs: Date.now() - start,
  };
}

export function summarizeProject(rootDir: string): ProjectSummary {
  const cwd = path.resolve(rootDir);
  const files = discoverSchemaFiles(cwd);
  const byDialect: Record<string, number> = {};
  let tablesCount = 0;

  for (const file of files) {
    let content = '';
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }

    const kind = classifyFileDialect(file, content);
    const label = kind === 'auto' ? 'sql' : kind;
    byDialect[label] = (byDialect[label] ?? 0) + 1;

    if (kind === 'prisma') {
      tablesCount += Object.keys(parsePrismaSnapshot(content).tables).length;
    } else if (kind === 'auto') {
      tablesCount += Object.keys(parseSqlSnapshot(content).tables).length;
    } else if (kind === 'laravel') {
      const creates = content.match(/Schema::create\s*\(/g);
      tablesCount += creates ? creates.length : 0;
    } else if (kind === 'drizzle') {
      const tables = content.match(/\b(?:pgTable|mysqlTable|sqliteTable)\s*\(/g);
      tablesCount += tables ? tables.length : 0;
    }
  }

  const report = auditProject({ cwd });

  return {
    filesTotal: files.length,
    byDialect,
    tablesCount,
    findings: report.summary,
  };
}
