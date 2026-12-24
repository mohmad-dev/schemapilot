# SchemaPilot (`@mohmad-dev/schemapilot`)

[![CI](https://github.com/mohmad-dev/schemapilot/actions/workflows/ci.yml/badge.svg)](https://github.com/mohmad-dev/schemapilot/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Node >=18](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)

**Zero-dependency database migration & schema safety linter, lock/downtime analyzer, and schema drift detector** for **SQL (PostgreSQL / MySQL / SQLite)**, **Laravel Migrations**, **Prisma**, and **Drizzle** — built as a fast CLI, typed TypeScript library, and GitHub Action.

---

## Why SchemaPilot?

Database outages during deployments usually come from migrations that pass locally on empty tables and fail or lock production:
- Adding `NOT NULL` columns without a `DEFAULT` (immediate failure on populated tables + write lock)
- Running `CREATE INDEX` or `DROP INDEX` without `CONCURRENTLY` on PostgreSQL (blocks production reads/writes)
- Destructive `DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, or `RENAME` statements breaking live application pods during rolling deploys
- Monetary columns modeled with `FLOAT` / `REAL` / `DOUBLE` instead of `NUMERIC` / `DECIMAL`
- Missing primary keys, unindexed foreign keys, empty Laravel `down()` rollbacks, or breaking schema drift between releases

SchemaPilot runs **100% locally with zero network calls and zero runtime dependencies**, and outputs **pretty terminal reports**, **JSON**, or **SARIF 2.1.0** for GitHub Code Scanning.

---

## Installation & Quick Start

```bash
# Run directly with npx
npx @mohmad-dev/schemapilot check

# Or install globally
npm install -g @mohmad-dev/schemapilot
schemapilot check
```

### Programmatic API (TypeScript / ESM / CJS)

```ts
import { auditProject, diffSchemas, formatReport } from '@mohmad-dev/schemapilot';

const report = auditProject({
  cwd: process.cwd(),
  dialect: 'auto', // 'auto' | 'postgres' | 'mysql' | 'sqlite' | 'laravel' | 'prisma' | 'drizzle'
  strict: false,
});

console.log(formatReport(report, 'pretty'));
if (!report.passed) {
  process.exit(1);
}
```

---

## CLI Commands & Flags

| Command | Purpose | Key Options |
|---|---|---|
| `schemapilot [check] [path...]` | Audit `.sql`, Laravel migrations, `.prisma`, and Drizzle schemas | `--dialect`, `--strict`, `--ignore`, `--format pretty\|json\|sarif` |
| `schemapilot diff <before> <after>` | Detect breaking schema drift between two SQL or Prisma snapshots | `--format pretty\|json`, `--strict` |
| `schemapilot summary [path]` | Summarize discovered schema files, dialects, and tables | `--format pretty\|json` |

Global flags: `--no-color`, `-h` / `--help`, `-v` / `--version`.

---

## Built-in Rules

| Rule ID | Severity | Description |
|---|---|---|
| `DROP_TABLE` | `error` | Dropping a table causes irreversible data loss |
| `DROP_COLUMN` | `error` | Dropping a column breaks active queries during rolling deploys |
| `TRUNCATE_TABLE` | `error` | `TRUNCATE` deletes all rows and acquires exclusive locks |
| `RENAME_OBJECT` | `error` | Renaming tables/columns breaks live application code mid-deploy |
| `ADD_NOT_NULL_WITHOUT_DEFAULT` | `error` | Adding a `NOT NULL` column without `DEFAULT` fails on populated tables |
| `CREATE_INDEX_NOT_CONCURRENT` | `warning` | PostgreSQL `CREATE INDEX` without `CONCURRENTLY` blocks writes |
| `DROP_INDEX_NOT_CONCURRENT` | `warning` | PostgreSQL `DROP INDEX` without `CONCURRENTLY` takes an exclusive lock |
| `ALTER_COLUMN_TYPE` | `warning` | Changing column type can trigger a full table rewrite and lock |
| `MISSING_PRIMARY_KEY` | `warning` | Table/model lacks a primary key |
| `FOREIGN_KEY_MISSING_INDEX` | `warning` | Foreign key column has no index |
| `FLOAT_FOR_MONEY` | `warning` | Monetary column uses floating-point type instead of `DECIMAL`/`NUMERIC` |
| `MISSING_DOWN_MIGRATION` | `info` | Laravel migration missing or empty `down()` rollback |
| `NON_IDEMPOTENT_DDL` | `info` | `CREATE TABLE` / `DROP TABLE` missing `IF [NOT] EXISTS` |
| `DIFF_*` | `error` / `warning` | Breaking table/column/type/nullability/index drift detected by `diff` |

---

## Inline Suppressions

Suppress an intentional operation on the preceding line or same line:

```sql
-- schemapilot-ignore DROP_TABLE, NON_IDEMPOTENT_DDL
DROP TABLE legacy_sessions;

CREATE INDEX idx_small_lookup ON countries (code); -- schemapilot-ignore CREATE_INDEX_NOT_CONCURRENT
```

---

## GitHub Actions CI & SARIF

```yaml
name: Schema Safety Check
on: [pull_request]

jobs:
  schemapilot:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: mohmad-dev/schemapilot@v1.0.0
        with:
          path: '.'
          strict: 'false'
```

Or upload SARIF directly to GitHub Code Scanning:

```yaml
      - run: npx --yes @mohmad-dev/schemapilot check --format sarif > schemapilot.sarif
      - uses: github/codeql-action/upload-sarif@v3
        with:
          sarif_file: schemapilot.sarif
```

---

## License

MIT © [mohmad-dev](https://github.com/mohmad-dev)
