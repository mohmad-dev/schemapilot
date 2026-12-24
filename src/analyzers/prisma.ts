import { buildIgnoreIndex, isLineIgnored } from '../ignore.js';
import type { ColumnDef, Finding, SchemaSnapshot, TableDef } from '../types.js';

const MONEY_FIELD_RE =
  /(?:^|_)(?:price|amount|total|balance|salary|cost|fee|tax|subtotal|discount)(?:$|_)|(?:Price|Amount|Total|Balance|Salary|Cost|Fee|Tax|Subtotal|Discount)$/;

interface ParsedModel {
  name: string;
  startLine: number;
  fields: Array<{
    name: string;
    type: string;
    rawType: string;
    nullable: boolean;
    hasDefault: boolean;
    isId: boolean;
    isUnique: boolean;
    relationFields: string[];
    line: number;
    rawLine: string;
  }>;
  hasBlockId: boolean;
  blockIndexes: string[][];
}

function parsePrismaModels(content: string): ParsedModel[] {
  const lines = content.split(/\r?\n/);
  const models: ParsedModel[] = [];

  let current: ParsedModel | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const lineNum = i + 1;
    const trimmed = line.trim();

    if (!current) {
      const modelMatch = /^model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(trimmed);
      if (modelMatch) {
        current = {
          name: modelMatch[1] ?? '',
          startLine: lineNum,
          fields: [],
          hasBlockId: false,
          blockIndexes: [],
        };
      }
      continue;
    }

    if (trimmed === '}') {
      models.push(current);
      current = null;
      continue;
    }

    const closesOnThisLine = trimmed.endsWith('}');
    const effectiveLine = closesOnThisLine ? trimmed.slice(0, -1).trim() : trimmed;

    if (effectiveLine.length === 0 || effectiveLine.startsWith('//')) {
      if (closesOnThisLine) {
        models.push(current);
        current = null;
      }
      continue;
    }

    if (/^@@id\s*\(/.test(effectiveLine)) {
      current.hasBlockId = true;
      if (closesOnThisLine) {
        models.push(current);
        current = null;
      }
      continue;
    }

    const idxMatch = /^@@(?:index|unique)\s*\(\s*\[([^\]]+)\]/.exec(effectiveLine);
    if (idxMatch) {
      const cols = (idxMatch[1] ?? '')
        .split(',')
        .map((c) => c.trim().replace(/^"|"$/g, ''))
        .filter(Boolean);
      current.blockIndexes.push(cols);
      if (closesOnThisLine) {
        models.push(current);
        current = null;
      }
      continue;
    }

    if (effectiveLine.startsWith('@@')) {
      if (closesOnThisLine) {
        models.push(current);
        current = null;
      }
      continue;
    }

    const fieldMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*(\[\]|\?)?)(.*)$/.exec(
      effectiveLine,
    );
    if (!fieldMatch) {
      if (closesOnThisLine) {
        models.push(current);
        current = null;
      }
      continue;
    }

    const fieldName = fieldMatch[1] ?? '';
    const rawType = fieldMatch[2] ?? '';
    const baseType = rawType.replace(/[?[\]]/g, '');
    const attrs = fieldMatch[4] ?? '';

    const relMatch = /@relation\([^)]*fields:\s*\[([^\]]+)\]/.exec(attrs);
    const relationFields = relMatch
      ? (relMatch[1] ?? '')
          .split(',')
          .map((f) => f.trim())
          .filter(Boolean)
      : [];

    current.fields.push({
      name: fieldName,
      type: baseType,
      rawType,
      nullable: rawType.endsWith('?'),
      hasDefault: /@default\s*\(/.test(attrs),
      isId: /@id\b/.test(attrs),
      isUnique: /@unique\b/.test(attrs),
      relationFields,
      line: lineNum,
      rawLine: effectiveLine,
    });

    if (closesOnThisLine) {
      models.push(current);
      current = null;
    }
  }

  return models;
}

export function analyzePrismaSchema(content: string, file: string): Finding[] {
  const findings: Finding[] = [];
  const ignoreIndex = buildIgnoreIndex(content);
  const models = parsePrismaModels(content);

  const pushFinding = (finding: Omit<Finding, 'file' | 'dialect'>) => {
    if (isLineIgnored(ignoreIndex, finding.line, finding.ruleId)) return;
    findings.push({
      ...finding,
      file,
      dialect: 'prisma',
    });
  };

  for (const model of models) {
    const hasPk = model.hasBlockId || model.fields.some((f) => f.isId);
    if (!hasPk) {
      pushFinding({
        ruleId: 'MISSING_PRIMARY_KEY',
        severity: 'warning',
        message: `Prisma model "${model.name}" has no @id or @@id primary key.`,
        line: model.startLine,
        snippet: `model ${model.name} {`,
        suggestion: 'Add an @id field (or @@id([...])) so Prisma can uniquely identify rows.',
      });
    }

    const uniqueFields = new Set(
      model.fields.filter((f) => f.isUnique || f.isId).map((f) => f.name),
    );
    const indexedFirstCols = new Set(model.blockIndexes.map((cols) => cols[0] ?? '').filter(Boolean));

    for (const field of model.fields) {
      if (field.type === 'Float' && MONEY_FIELD_RE.test(field.name)) {
        pushFinding({
          ruleId: 'FLOAT_FOR_MONEY',
          severity: 'warning',
          message: `Prisma field "${model.name}.${field.name}" uses Float for monetary data.`,
          line: field.line,
          snippet: field.rawLine,
          suggestion: 'Use Decimal (@db.Decimal(12, 2)) or Int (minor currency units).',
        });
      }

      for (const fkCol of field.relationFields) {
        if (!uniqueFields.has(fkCol) && !indexedFirstCols.has(fkCol)) {
          pushFinding({
            ruleId: 'FOREIGN_KEY_MISSING_INDEX',
            severity: 'warning',
            message: `Foreign key field "${model.name}.${fkCol}" has no @@index([${fkCol}]) or @unique.`,
            line: field.line,
            snippet: field.rawLine,
            suggestion: `Add @@index([${fkCol}]) inside model ${model.name}.`,
          });
        }
      }
    }
  }

  return findings;
}

export function parsePrismaSnapshot(content: string): SchemaSnapshot {
  const models = parsePrismaModels(content);
  const tables: Record<string, TableDef> = {};

  for (const model of models) {
    const tableKey = model.name.toLowerCase();
    const columns: Record<string, ColumnDef> = {};
    const foreignKeys: string[] = [];

    for (const field of model.fields) {
      if (field.relationFields.length > 0) {
        for (const fk of field.relationFields) {
          foreignKeys.push(fk.toLowerCase());
        }
        continue;
      }
      // Skip relation list fields like `posts Post[]`
      if (field.rawType.endsWith('[]')) continue;

      const colKey = field.name.toLowerCase();
      columns[colKey] = {
        name: colKey,
        type: field.type.toLowerCase(),
        nullable: field.nullable,
        hasDefault: field.hasDefault,
        isPrimaryKey: field.isId,
        isForeignKey: false,
      };
    }

    for (const fk of foreignKeys) {
      if (columns[fk]) {
        columns[fk].isForeignKey = true;
      }
    }

    tables[tableKey] = {
      name: tableKey,
      columns,
      indexes: model.blockIndexes.map((cols) => cols.map((c) => c.toLowerCase()).join(',')),
      foreignKeys,
      hasPrimaryKey: model.hasBlockId || model.fields.some((f) => f.isId),
    };
  }

  return { tables, dialect: 'prisma' };
}
