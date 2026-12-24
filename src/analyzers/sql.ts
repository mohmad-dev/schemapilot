import { buildIgnoreIndex, isLineIgnored } from '../ignore.js';
import type { ColumnDef, Dialect, Finding, SchemaSnapshot, TableDef } from '../types.js';

const MONEY_COLUMN_RE =
  /(?:^|_)(?:price|amount|total|balance|salary|cost|fee|tax|subtotal|discount)(?:$|_)/i;

interface Statement {
  text: string;
  startLine: number;
}

function stripSqlCommentsPreservingLines(sql: string): string {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;

  while (i < sql.length) {
    const ch = sql[i] ?? '';
    const next = sql[i + 1] ?? '';

    if (!inSingle && !inDouble) {
      if (ch === '-' && next === '-') {
        while (i < sql.length && sql[i] !== '\n') {
          i++;
        }
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < sql.length && !((sql[i] ?? '') === '*' && (sql[i + 1] ?? '') === '/')) {
          if (sql[i] === '\n') out += '\n';
          i++;
        }
        i += 2;
        continue;
      }
    }

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    }

    out += ch;
    i++;
  }

  return out;
}

function splitSqlStatements(cleanedSql: string): Statement[] {
  const statements: Statement[] = [];
  let current = '';
  let currentStartLine = 1;
  let line = 1;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < cleanedSql.length; i++) {
    const ch = cleanedSql[i] ?? '';
    if (ch === '\n') line++;

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    }

    if (ch === ';' && !inSingle && !inDouble) {
      if (current.trim().length > 0) {
        statements.push({ text: current.trim(), startLine: currentStartLine });
      }
      current = '';
      currentStartLine = line;
      continue;
    }

    if (current.trim().length === 0 && /\s/.test(ch)) {
      currentStartLine = line;
      continue;
    }

    current += ch;
  }

  if (current.trim().length > 0) {
    statements.push({ text: current.trim(), startLine: currentStartLine });
  }

  return statements;
}

function normalizeIdentifier(raw: string): string {
  return raw.replace(/[`"[\]]/g, '').trim().toLowerCase();
}

function splitTopLevelCommas(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i] ?? '';
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '(') depth++;
      else if (ch === ')' && depth > 0) depth--;
      else if (ch === ',' && depth === 0) {
        if (current.trim().length > 0) parts.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim().length > 0) parts.push(current.trim());
  return parts;
}

function detectSqlDialect(sql: string, explicit?: Dialect): Dialect {
  if (explicit && explicit !== 'auto') return explicit;
  if (/\b(?:SERIAL|BIGSERIAL|JSONB|TIMESTAMPTZ|CONCURRENTLY)\b/i.test(sql)) return 'postgres';
  if (/\b(?:AUTO_INCREMENT|ENGINE\s*=|TINYINT|UNSIGNED)\b|`[a-z_]+`/i.test(sql)) return 'mysql';
  if (/\bAUTOINCREMENT\b|\bPRAGMA\b/i.test(sql)) return 'sqlite';
  return 'postgres';
}

function extractBalancedParen(text: string, openIdx: number): { inner: string; endIdx: number } {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i] ?? '';
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) {
          return { inner: text.slice(openIdx + 1, i), endIdx: i };
        }
      }
    }
  }

  return { inner: text.slice(openIdx + 1), endIdx: text.length - 1 };
}

function makeSnippet(text: string): string {
  const firstLine = text.split(/\r?\n/)[0] ?? '';
  return firstLine.length > 100 ? `${firstLine.slice(0, 97)}...` : firstLine;
}

export function analyzeSql(content: string, file: string, dialect: Dialect = 'auto'): Finding[] {
  const findings: Finding[] = [];
  const ignoreIndex = buildIgnoreIndex(content);
  const effectiveDialect = detectSqlDialect(content, dialect);
  const cleaned = stripSqlCommentsPreservingLines(content);
  const statements = splitSqlStatements(cleaned);

  const pushFinding = (finding: Omit<Finding, 'file' | 'dialect'>) => {
    if (isLineIgnored(ignoreIndex, finding.line, finding.ruleId)) return;
    findings.push({
      ...finding,
      file,
      dialect: effectiveDialect,
    });
  };

  // Track created indexes across the file so FK missing index checks are accurate
  const explicitIndexes = new Set<string>();
  for (const stmt of statements) {
    const idxMatch = /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?:[`"\w.]+\s+)?ON\s+([`"\w.]+)\s*\(([^)]+)\)/i.exec(
      stmt.text,
    );
    if (idxMatch) {
      const table = normalizeIdentifier((idxMatch[1] ?? '').split('.').pop() ?? '');
      const cols = (idxMatch[2] ?? '')
        .split(',')
        .map((c) => normalizeIdentifier(c.split(/\s+/)[0] ?? ''));
      if (cols[0]) {
        explicitIndexes.add(`${table}.${cols[0]}`);
      }
    }
  }

  for (const stmt of statements) {
    const sql = stmt.text;
    const line = stmt.startLine;
    const snippet = makeSnippet(sql);

    if (/^\s*DROP\s+TABLE\b/i.test(sql)) {
      pushFinding({
        ruleId: 'DROP_TABLE',
        severity: 'error',
        message: 'Dropping a table causes irreversible data loss in production.',
        line,
        snippet,
        suggestion: 'Deprecate reads/writes first, archive data, and drop in a follow-up release.',
      });
      if (!/\bIF\s+EXISTS\b/i.test(sql)) {
        pushFinding({
          ruleId: 'NON_IDEMPOTENT_DDL',
          severity: 'info',
          message: 'DROP TABLE without IF EXISTS is not idempotent on re-runs.',
          line,
          snippet,
          suggestion: 'Use DROP TABLE IF EXISTS ... when dropping obsolete tables.',
        });
      }
      continue;
    }

    if (/^\s*TRUNCATE\b/i.test(sql)) {
      pushFinding({
        ruleId: 'TRUNCATE_TABLE',
        severity: 'error',
        message: 'TRUNCATE TABLE deletes all rows and acquires an exclusive lock.',
        line,
        snippet,
        suggestion: 'Avoid TRUNCATE in schema migrations; use batched deletes if purging rows.',
      });
      continue;
    }

    if (/\bALTER\s+TABLE\b[\s\S]*\bDROP\s+COLUMN\b/i.test(sql)) {
      pushFinding({
        ruleId: 'DROP_COLUMN',
        severity: 'error',
        message: 'Dropping a column breaks running application code during rolling deploys.',
        line,
        snippet,
        suggestion: 'Stop reading/writing the column in app code first, then drop it in a later migration.',
      });
    }

    if (
      /\bALTER\s+TABLE\b[\s\S]*\bRENAME\s+(?:COLUMN|TO)\b/i.test(sql) ||
      /^\s*RENAME\s+TABLE\b/i.test(sql)
    ) {
      pushFinding({
        ruleId: 'RENAME_OBJECT',
        severity: 'error',
        message: 'Renaming a table or column breaks old application instances mid-deploy.',
        line,
        snippet,
        suggestion: 'Use expand-and-contract: add the new column/table, backfill, switch traffic, then drop the old one.',
      });
    }

    if (/\bALTER\s+TABLE\b[\s\S]*\bADD\s+(?:COLUMN\s+)?/i.test(sql)) {
      const addMatch =
        /\bADD\s+(?:COLUMN\s+)?([`"\w]+)\s+([^,;]+)/i.exec(sql);
      if (addMatch) {
        const colName = normalizeIdentifier(addMatch[1] ?? '');
        const colDef = addMatch[2] ?? '';
        if (/\bNOT\s+NULL\b/i.test(colDef) && !/\bDEFAULT\b/i.test(colDef)) {
          pushFinding({
            ruleId: 'ADD_NOT_NULL_WITHOUT_DEFAULT',
            severity: 'error',
            message: `Adding NOT NULL column "${colName}" without a DEFAULT fails on non-empty tables and locks writes.`,
            line,
            snippet,
            suggestion: 'Add the column as nullable first (or with a constant DEFAULT), backfill, then add NOT NULL.',
          });
        }
        if (MONEY_COLUMN_RE.test(colName) && /\b(?:FLOAT|DOUBLE|REAL)\b/i.test(colDef)) {
          pushFinding({
            ruleId: 'FLOAT_FOR_MONEY',
            severity: 'warning',
            message: `Column "${colName}" stores monetary/decimal values using floating-point type.`,
            line,
            snippet,
            suggestion: 'Use NUMERIC(12,2) / DECIMAL(12,2) or integer minor units (e.g., cents/piasters).',
          });
        }
      }
    }

    if (
      /\bALTER\s+TABLE\b[\s\S]*\b(?:ALTER\s+COLUMN|MODIFY\s+COLUMN|CHANGE\s+COLUMN)\b[\s\S]*\b(?:TYPE|INT|BIGINT|VARCHAR|TEXT|NUMERIC|DECIMAL|BOOLEAN)\b/i.test(
        sql,
      )
    ) {
      pushFinding({
        ruleId: 'ALTER_COLUMN_TYPE',
        severity: 'warning',
        message: 'Altering a column type can trigger a full table rewrite and lock.',
        line,
        snippet,
        suggestion: 'Create a new column, dual-write/backfill, swap reads, and remove the legacy column.',
      });
    }

    if (
      effectiveDialect === 'postgres' &&
      /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(sql) &&
      !/\bCONCURRENTLY\b/i.test(sql)
    ) {
      pushFinding({
        ruleId: 'CREATE_INDEX_NOT_CONCURRENT',
        severity: 'warning',
        message: 'CREATE INDEX without CONCURRENTLY blocks writes in PostgreSQL.',
        line,
        snippet,
        suggestion: 'Use CREATE INDEX CONCURRENTLY (outside a transaction block).',
      });
    }

    if (
      effectiveDialect === 'postgres' &&
      /^\s*DROP\s+INDEX\b/i.test(sql) &&
      !/\bCONCURRENTLY\b/i.test(sql)
    ) {
      pushFinding({
        ruleId: 'DROP_INDEX_NOT_CONCURRENT',
        severity: 'warning',
        message: 'DROP INDEX without CONCURRENTLY acquires an ACCESS EXCLUSIVE lock in PostgreSQL.',
        line,
        snippet,
        suggestion: 'Use DROP INDEX CONCURRENTLY IF EXISTS ... to avoid blocking queries.',
      });
    }

    const createTableMatch =
      /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"\w.]+)\s*\(/i.exec(sql);
    if (createTableMatch) {
      const tableName = normalizeIdentifier((createTableMatch[1] ?? '').split('.').pop() ?? '');
      if (!/\bIF\s+NOT\s+EXISTS\b/i.test(sql)) {
        pushFinding({
          ruleId: 'NON_IDEMPOTENT_DDL',
          severity: 'info',
          message: `CREATE TABLE "${tableName}" without IF NOT EXISTS is not idempotent.`,
          line,
          snippet,
          suggestion: `Use CREATE TABLE IF NOT EXISTS ${tableName} (...) for safer replayability.`,
        });
      }

      const openIdx = sql.indexOf('(');
      const { inner } = extractBalancedParen(sql, openIdx);
      const items = splitTopLevelCommas(inner);

      let hasPrimaryKey = false;
      const foreignKeyCols: Array<{ col: string; isUnique: boolean }> = [];

      for (const item of items) {
        if (/^(?:CONSTRAINT\s+[`"\w]+\s+)?PRIMARY\s+KEY\b/i.test(item)) {
          hasPrimaryKey = true;
          continue;
        }
        if (/^(?:CONSTRAINT\s+[`"\w]+\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)/i.test(item)) {
          const fkMatch = /FOREIGN\s+KEY\s*\(([^)]+)\)/i.exec(item);
          const fkCol = normalizeIdentifier((fkMatch?.[1] ?? '').split(',')[0] ?? '');
          if (fkCol) foreignKeyCols.push({ col: fkCol, isUnique: false });
          continue;
        }
        if (/^(?:CONSTRAINT|UNIQUE|INDEX|KEY|CHECK)\b/i.test(item)) {
          continue;
        }

        const colMatch = /^([`"\w]+)\s+([^\s(]+(?:\s*\([^)]+\))?)(.*)$/i.exec(item);
        if (!colMatch) continue;
        const colName = normalizeIdentifier(colMatch[1] ?? '');
        const colType = (colMatch[2] ?? '').trim();
        const rest = colMatch[3] ?? '';

        if (/\bPRIMARY\s+KEY\b/i.test(item)) {
          hasPrimaryKey = true;
        }

        if (MONEY_COLUMN_RE.test(colName) && /\b(?:FLOAT|DOUBLE|REAL)\b/i.test(colType)) {
          pushFinding({
            ruleId: 'FLOAT_FOR_MONEY',
            severity: 'warning',
            message: `Column "${tableName}.${colName}" uses ${colType} for monetary data.`,
            line,
            snippet: item,
            suggestion: 'Use NUMERIC(12,2) / DECIMAL(12,2) or integer minor units.',
          });
        }

        if (/\bREFERENCES\b/i.test(rest) && !/\bPRIMARY\s+KEY\b/i.test(rest)) {
          foreignKeyCols.push({
            col: colName,
            isUnique: /\bUNIQUE\b/i.test(rest),
          });
        }
      }

      if (!hasPrimaryKey) {
        pushFinding({
          ruleId: 'MISSING_PRIMARY_KEY',
          severity: 'warning',
          message: `Table "${tableName}" has no PRIMARY KEY defined.`,
          line,
          snippet,
          suggestion: 'Add a primary key (e.g., id BIGSERIAL PRIMARY KEY or UUID PRIMARY KEY).',
        });
      }

      for (const fk of foreignKeyCols) {
        if (!fk.isUnique && !explicitIndexes.has(`${tableName}.${fk.col}`)) {
          pushFinding({
            ruleId: 'FOREIGN_KEY_MISSING_INDEX',
            severity: 'warning',
            message: `Foreign key "${tableName}.${fk.col}" has no index, which can slow JOINs and parent deletes.`,
            line,
            snippet,
            suggestion: `Add an index on (${fk.col}) via CREATE INDEX${effectiveDialect === 'postgres' ? ' CONCURRENTLY' : ''}.`,
          });
        }
      }
    }
  }

  return findings;
}

export function parseSqlSnapshot(content: string): SchemaSnapshot {
  const tables: Record<string, TableDef> = {};
  const dialect = detectSqlDialect(content);
  const cleaned = stripSqlCommentsPreservingLines(content);
  const statements = splitSqlStatements(cleaned);

  for (const stmt of statements) {
    const sql = stmt.text;
    const createTableMatch =
      /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"\w.]+)\s*\(/i.exec(sql);
    if (createTableMatch) {
      const tableName = normalizeIdentifier((createTableMatch[1] ?? '').split('.').pop() ?? '');
      const openIdx = sql.indexOf('(');
      const { inner } = extractBalancedParen(sql, openIdx);
      const items = splitTopLevelCommas(inner);

      const columns: Record<string, ColumnDef> = {};
      const indexes: string[] = [];
      const foreignKeys: string[] = [];
      let hasPrimaryKey = false;

      for (const item of items) {
        if (/^(?:CONSTRAINT\s+[`"\w]+\s+)?PRIMARY\s+KEY\s*\(([^)]+)\)/i.test(item)) {
          hasPrimaryKey = true;
          const pkMatch = /PRIMARY\s+KEY\s*\(([^)]+)\)/i.exec(item);
          for (const c of (pkMatch?.[1] ?? '').split(',')) {
            const cn = normalizeIdentifier(c);
            if (columns[cn]) columns[cn].isPrimaryKey = true;
          }
          continue;
        }
        if (/^(?:CONSTRAINT\s+[`"\w]+\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)/i.test(item)) {
          const fkMatch = /FOREIGN\s+KEY\s*\(([^)]+)\)/i.exec(item);
          const fkCol = normalizeIdentifier((fkMatch?.[1] ?? '').split(',')[0] ?? '');
          if (fkCol) {
            foreignKeys.push(fkCol);
            if (columns[fkCol]) columns[fkCol].isForeignKey = true;
          }
          continue;
        }
        if (/^(?:CONSTRAINT|UNIQUE|INDEX|KEY|CHECK)\b/i.test(item)) {
          continue;
        }

        const colMatch = /^([`"\w]+)\s+([^\s,]+(?:\s*\([^)]+\))?)(.*)$/i.exec(item);
        if (!colMatch) continue;
        const colName = normalizeIdentifier(colMatch[1] ?? '');
        const colType = (colMatch[2] ?? '').trim().toLowerCase();
        const rest = colMatch[3] ?? '';
        const isPk = /\bPRIMARY\s+KEY\b/i.test(rest);
        const isFk = /\bREFERENCES\b/i.test(rest);
        if (isPk) hasPrimaryKey = true;
        if (isFk) foreignKeys.push(colName);

        columns[colName] = {
          name: colName,
          type: colType,
          nullable: !/\bNOT\s+NULL\b/i.test(rest) && !isPk,
          hasDefault: /\bDEFAULT\b/i.test(rest),
          isPrimaryKey: isPk,
          isForeignKey: isFk,
        };
      }

      tables[tableName] = {
        name: tableName,
        columns,
        indexes,
        foreignKeys,
        hasPrimaryKey,
      };
      continue;
    }

    const idxMatch =
      /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?:[`"\w.]+\s+)?ON\s+([`"\w.]+)\s*\(([^)]+)\)/i.exec(
        sql,
      );
    if (idxMatch) {
      const tableName = normalizeIdentifier((idxMatch[1] ?? '').split('.').pop() ?? '');
      const cols = (idxMatch[2] ?? '')
        .split(',')
        .map((c) => normalizeIdentifier(c.split(/\s+/)[0] ?? ''))
        .filter(Boolean)
        .join(',');
      if (tables[tableName] && cols) {
        tables[tableName].indexes.push(cols);
      }
    }
  }

  return { tables, dialect };
}
