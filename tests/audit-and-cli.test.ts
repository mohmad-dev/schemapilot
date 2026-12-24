import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { auditProject, summarizeProject } from '../src/audit.js';
import { formatReport } from '../src/formatters.js';

const tempDirs: string[] = [];

function makeTempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'schemapilot-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('auditProject & formatters', () => {
  it('discovers SQL, Laravel, Prisma, and Drizzle files while skipping node_modules', () => {
    const dir = makeTempProject();
    fs.mkdirSync(path.join(dir, 'migrations'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'database', 'migrations'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true });

    fs.writeFileSync(
      path.join(dir, 'migrations', '001.sql'),
      'CREATE TABLE IF NOT EXISTS users (id BIGSERIAL PRIMARY KEY);\n',
    );
    fs.writeFileSync(
      path.join(dir, 'database', 'migrations', '2026_init.php'),
      '<?php Schema::dropIfExists("old");',
    );
    fs.writeFileSync(
      path.join(dir, 'schema.prisma'),
      'model Account {\n  id Int @id\n  balance Float\n}\n',
    );
    fs.writeFileSync(
      path.join(dir, 'drizzle.ts'),
      "import { pgTable, serial, text } from 'drizzle-orm/pg-core';\nexport const logs = pgTable('logs', { id: serial('id').primaryKey(), msg: text('msg') });\n",
    );
    fs.writeFileSync(
      path.join(dir, 'node_modules', 'pkg', 'ignored.sql'),
      'DROP TABLE should_be_ignored;',
    );

    const report = auditProject({ cwd: dir });
    expect(report.filesScanned).toBe(4);
    expect(report.passed).toBe(false);
    expect(report.summary.errors).toBe(1);
    expect(report.summary.warnings).toBe(1);

    const sarif = JSON.parse(formatReport(report, 'sarif'));
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.runs[0].tool.driver.name).toBe('SchemaPilot');
    expect(sarif.runs[0].results.length).toBe(report.findings.length);

    const summary = summarizeProject(dir);
    expect(summary.filesTotal).toBe(4);
    expect(summary.tablesCount).toBe(3);
  });

  it('supports ignoreRules and strict mode', () => {
    const dir = makeTempProject();
    fs.writeFileSync(
      path.join(dir, 'warn.sql'),
      'CREATE INDEX idx_users_email ON users (email);',
    );

    const normal = auditProject({ cwd: dir, dialect: 'postgres' });
    expect(normal.passed).toBe(true);
    expect(normal.summary.warnings).toBe(1);

    const strict = auditProject({ cwd: dir, dialect: 'postgres', strict: true });
    expect(strict.passed).toBe(false);

    const ignored = auditProject({
      cwd: dir,
      dialect: 'postgres',
      strict: true,
      ignoreRules: ['CREATE_INDEX_NOT_CONCURRENT'],
    });
    expect(ignored.passed).toBe(true);
  });
});

describe('CLI integration (dist/cli.js)', () => {
  it('runs check, diff, summary, and --version on real files', () => {
    const cliPath = path.resolve('dist/cli.js');
    if (!fs.existsSync(cliPath)) {
      // Build if running vitest before tsup
      execFileSync('npx', ['tsup', 'src/cli.ts', '--format', 'esm'], {
        shell: true,
        stdio: 'pipe',
      });
    }

    const version = execFileSync(process.execPath, [cliPath, '--version'], {
      encoding: 'utf8',
    }).trim();
    expect(version).toBe('1.0.0');

    const dir = makeTempProject();
    const v1 = path.join(dir, 'v1.sql');
    const v2 = path.join(dir, 'v2.sql');
    fs.writeFileSync(v1, 'CREATE TABLE IF NOT EXISTS items (id BIGSERIAL PRIMARY KEY, name TEXT);\n');
    fs.writeFileSync(v2, 'CREATE TABLE IF NOT EXISTS items (id BIGSERIAL PRIMARY KEY);\n');

    const checkOut = execFileSync(process.execPath, [cliPath, 'check', dir, '--format', 'json'], {
      encoding: 'utf8',
    });
    const parsedCheck = JSON.parse(checkOut);
    expect(parsedCheck.passed).toBe(true);
    expect(parsedCheck.filesScanned).toBe(2);

    const summaryOut = execFileSync(process.execPath, [cliPath, 'summary', dir, '--format', 'json'], {
      encoding: 'utf8',
    });
    expect(JSON.parse(summaryOut).tablesCount).toBe(2);

    let diffExit = 0;
    try {
      execFileSync(process.execPath, [cliPath, 'diff', v1, v2, '--format', 'json'], {
        encoding: 'utf8',
      });
    } catch (err: unknown) {
      const e = err as { status?: number; stdout?: string };
      diffExit = e.status ?? 0;
      const diffJson = JSON.parse(e.stdout ?? '{}');
      expect(diffJson.passed).toBe(false);
    }
    expect(diffExit).toBe(1);
  });
});
