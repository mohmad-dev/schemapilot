import { parsePrismaSnapshot } from './analyzers/prisma.js';
import { parseSqlSnapshot } from './analyzers/sql.js';
import type { DiffReport, Finding, SchemaSnapshot, TableModification } from './types.js';

function parseSnapshotAuto(content: string, fileName?: string): SchemaSnapshot {
  if (fileName?.endsWith('.prisma') || /^\s*model\s+[A-Za-z_]/m.test(content)) {
    return parsePrismaSnapshot(content);
  }
  return parseSqlSnapshot(content);
}

export function diffSchemas(
  beforeContent: string,
  afterContent: string,
  beforeFile = 'before',
  afterFile = 'after',
): DiffReport {
  const before = parseSnapshotAuto(beforeContent, beforeFile);
  const after = parseSnapshotAuto(afterContent, afterFile);

  const addedTables: string[] = [];
  const removedTables: string[] = [];
  const modifiedTables: TableModification[] = [];
  const findings: Finding[] = [];

  for (const tableName of Object.keys(after.tables)) {
    if (!before.tables[tableName]) {
      addedTables.push(tableName);
    }
  }

  for (const tableName of Object.keys(before.tables)) {
    const beforeTable = before.tables[tableName];
    const afterTable = after.tables[tableName];
    if (!beforeTable) continue;

    if (!afterTable) {
      removedTables.push(tableName);
      findings.push({
        ruleId: 'DIFF_TABLE_REMOVED',
        severity: 'error',
        message: `Table "${tableName}" was removed between ${beforeFile} and ${afterFile}.`,
        file: afterFile,
        line: 1,
        suggestion: 'Ensure all application references are removed before dropping the table.',
      });
      continue;
    }

    const addedColumns: string[] = [];
    const removedColumns: string[] = [];
    const changedColumns: TableModification['changedColumns'] = [];
    const addedIndexes: string[] = [];
    const removedIndexes: string[] = [];

    for (const colName of Object.keys(afterTable.columns)) {
      const afterCol = afterTable.columns[colName];
      const beforeCol = beforeTable.columns[colName];
      if (!afterCol) continue;

      if (!beforeCol) {
        addedColumns.push(colName);
        if (!afterCol.nullable && !afterCol.hasDefault) {
          findings.push({
            ruleId: 'ADD_NOT_NULL_WITHOUT_DEFAULT',
            severity: 'error',
            message: `New non-nullable column "${tableName}.${colName}" added without a default value.`,
            file: afterFile,
            line: 1,
            suggestion: 'Add a default value or make the column nullable first.',
          });
        }
        continue;
      }

      if (beforeCol.type !== afterCol.type) {
        changedColumns.push({
          name: colName,
          beforeType: beforeCol.type,
          afterType: afterCol.type,
          beforeNullable: beforeCol.nullable,
          afterNullable: afterCol.nullable,
        });
        findings.push({
          ruleId: 'DIFF_COLUMN_TYPE_CHANGED',
          severity: 'error',
          message: `Column "${tableName}.${colName}" type changed from "${beforeCol.type}" to "${afterCol.type}".`,
          file: afterFile,
          line: 1,
          suggestion: 'Use an expand-and-contract migration instead of altering column type in place.',
        });
      } else if (beforeCol.nullable && !afterCol.nullable) {
        changedColumns.push({
          name: colName,
          beforeType: beforeCol.type,
          afterType: afterCol.type,
          beforeNullable: beforeCol.nullable,
          afterNullable: afterCol.nullable,
        });
        findings.push({
          ruleId: 'DIFF_COLUMN_NOT_NULL_ADDED',
          severity: 'warning',
          message: `Column "${tableName}.${colName}" tightened from NULL to NOT NULL.`,
          file: afterFile,
          line: 1,
          suggestion: 'Verify no NULL rows exist and backfill before enforcing NOT NULL.',
        });
      }
    }

    for (const colName of Object.keys(beforeTable.columns)) {
      if (!afterTable.columns[colName]) {
        removedColumns.push(colName);
        findings.push({
          ruleId: 'DIFF_COLUMN_REMOVED',
          severity: 'error',
          message: `Column "${tableName}.${colName}" was removed.`,
          file: afterFile,
          line: 1,
          suggestion: 'Stop reading/writing this column in application code before dropping it.',
        });
      }
    }

    const beforeIdxSet = new Set(beforeTable.indexes);
    const afterIdxSet = new Set(afterTable.indexes);

    for (const idx of afterIdxSet) {
      if (!beforeIdxSet.has(idx)) addedIndexes.push(idx);
    }
    for (const idx of beforeIdxSet) {
      if (!afterIdxSet.has(idx)) {
        removedIndexes.push(idx);
        findings.push({
          ruleId: 'DIFF_INDEX_REMOVED',
          severity: 'warning',
          message: `Index on "${tableName}(${idx})" was removed.`,
          file: afterFile,
          line: 1,
          suggestion: 'Verify query plans will not regress without this index.',
        });
      }
    }

    if (
      addedColumns.length > 0 ||
      removedColumns.length > 0 ||
      changedColumns.length > 0 ||
      addedIndexes.length > 0 ||
      removedIndexes.length > 0
    ) {
      modifiedTables.push({
        table: tableName,
        addedColumns,
        removedColumns,
        changedColumns,
        addedIndexes,
        removedIndexes,
      });
    }
  }

  const summary = {
    errors: findings.filter((f) => f.severity === 'error').length,
    warnings: findings.filter((f) => f.severity === 'warning').length,
    infos: findings.filter((f) => f.severity === 'info').length,
  };

  return {
    passed: summary.errors === 0,
    addedTables,
    removedTables,
    modifiedTables,
    findings,
    summary,
  };
}
