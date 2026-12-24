#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { auditProject, summarizeProject } from './audit.js';
import { diffSchemas } from './diff.js';
import { formatDiffReport, formatReport, formatSummary } from './formatters.js';
import type { Dialect } from './types.js';

const VERSION = '1.0.0';

function printHelp(): void {
  console.log(`SchemaPilot v${VERSION}
Zero-dependency database migration & schema safety linter, lock analyzer, and drift detector.

Usage:
  schemapilot [check] [path...] [options]
  schemapilot diff <before> <after> [--format pretty|json] [--strict]
  schemapilot summary [path] [--format pretty|json]

Options:
  --dialect <type>     auto | postgres | mysql | sqlite | laravel | prisma | drizzle
  --strict             Treat warnings as errors (non-zero exit code)
  --ignore <rules>     Comma-separated rule IDs to suppress
  --format <type>      pretty | json | sarif (default: pretty)
  --no-color           Disable ANSI colors
  -v, --version        Print version
  -h, --help           Show help
`);
}

function main(): void {
  const args = process.argv.slice(2);
  let format: 'pretty' | 'json' | 'sarif' = 'pretty';
  let dialect: Dialect = 'auto';
  let strict = false;
  let color = process.stdout.isTTY !== false;
  const ignoreRules: string[] = [];
  const positionals: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '-h' || arg === '--help') {
      printHelp();
      process.exit(0);
    }
    if (arg === '-v' || arg === '--version') {
      console.log(VERSION);
      process.exit(0);
    }
    if (arg === '--no-color') {
      color = false;
      continue;
    }
    if (arg === '--strict') {
      strict = true;
      continue;
    }
    if (arg === '--format') {
      const val = (args[i + 1] ?? '').toLowerCase();
      if (val !== 'pretty' && val !== 'json' && val !== 'sarif') {
        console.error(`Invalid --format "${val}". Expected pretty, json, or sarif.`);
        process.exit(2);
      }
      format = val;
      i++;
      continue;
    }
    if (arg === '--dialect') {
      const val = (args[i + 1] ?? '').toLowerCase() as Dialect;
      dialect = val;
      i++;
      continue;
    }
    if (arg === '--ignore') {
      const val = args[i + 1] ?? '';
      for (const r of val.split(',')) {
        if (r.trim()) ignoreRules.push(r.trim());
      }
      i++;
      continue;
    }
    if (arg.startsWith('-')) {
      console.error(`Unknown option: ${arg}`);
      process.exit(2);
    }
    positionals.push(arg);
  }

  const subcommand = positionals[0];

  if (subcommand === 'diff') {
    const beforePath = positionals[1];
    const afterPath = positionals[2];
    if (!beforePath || !afterPath) {
      console.error('Usage: schemapilot diff <before> <after>');
      process.exit(2);
    }
    const absBefore = path.resolve(beforePath);
    const absAfter = path.resolve(afterPath);
    if (!fs.existsSync(absBefore) || !fs.existsSync(absAfter)) {
      console.error('One or both diff target files do not exist.');
      process.exit(2);
    }
    const report = diffSchemas(
      fs.readFileSync(absBefore, 'utf8'),
      fs.readFileSync(absAfter, 'utf8'),
      beforePath,
      afterPath,
    );
    const passed = report.summary.errors === 0 && (!strict || report.summary.warnings === 0);
    const diffOut = formatDiffReport(
      { ...report, passed },
      format === 'json' ? 'json' : 'pretty',
      { color },
    );
    console.log(diffOut);
    process.exit(passed ? 0 : 1);
  }

  if (subcommand === 'summary') {
    const target = positionals[1] ?? '.';
    const summary = summarizeProject(target);
    if (format === 'json') {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(formatSummary(summary));
    }
    process.exit(0);
  }

  const paths =
    subcommand === 'check'
      ? positionals.slice(1)
      : positionals;

  const report = auditProject({
    cwd: process.cwd(),
    paths: paths.length > 0 ? paths : ['.'],
    dialect,
    strict,
    ignoreRules,
  });

  console.log(formatReport(report, format, { color }));
  process.exit(report.passed ? 0 : 1);
}

main();
