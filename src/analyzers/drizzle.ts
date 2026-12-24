import { buildIgnoreIndex, isLineIgnored } from '../ignore.js';
import type { Finding } from '../types.js';

const MONEY_COLUMN_RE =
  /(?:^|_)(?:price|amount|total|balance|salary|cost|fee|tax|subtotal|discount)(?:$|_)|(?:Price|Amount|Total|Balance|Salary|Cost|Fee|Tax|Subtotal|Discount)$/;

export function analyzeDrizzleSchema(content: string, file: string): Finding[] {
  const findings: Finding[] = [];
  const ignoreIndex = buildIgnoreIndex(content);
  const lines = content.split(/\r?\n/);

  const pushFinding = (finding: Omit<Finding, 'file' | 'dialect'>) => {
    if (isLineIgnored(ignoreIndex, finding.line, finding.ruleId)) return;
    findings.push({
      ...finding,
      file,
      dialect: 'drizzle',
    });
  };

  const tableRegex = /(?:pgTable|mysqlTable|sqliteTable)\s*\(\s*['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;

  while ((match = tableRegex.exec(content)) !== null) {
    const tableName = match[1] ?? '';
    const startIdx = match.index;
    const startLine = content.slice(0, startIdx).split(/\r?\n/).length;

    // Find balanced parentheses for the table definition
    const openParen = content.indexOf('(', startIdx);
    if (openParen === -1) continue;

    let depth = 0;
    let endIdx = content.length;
    for (let i = openParen; i < content.length; i++) {
      const ch = content[i] ?? '';
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) {
          endIdx = i;
          break;
        }
      }
    }

    const block = content.slice(openParen + 1, endIdx);
    const blockLines = block.split(/\r?\n/);

    const hasPk = /\.primaryKey\s*\(|serial\s*\(|bigserial\s*\(/.test(block);
    if (!hasPk) {
      pushFinding({
        ruleId: 'MISSING_PRIMARY_KEY',
        severity: 'warning',
        message: `Drizzle table "${tableName}" has no .primaryKey() or serial key defined.`,
        line: startLine,
        snippet: (lines[startLine - 1] ?? '').trim(),
        suggestion: 'Add a .primaryKey() column to the table definition.',
      });
    }

    const hasIndexBuilder = /\b(?:uniqueIndex|index)\s*\(/.test(block);

    for (let offset = 0; offset < blockLines.length; offset++) {
      const lineText = blockLines[offset] ?? '';
      const lineNum = startLine + offset;
      const trimmed = lineText.trim();

      const colMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([a-zA-Z0-9_]+)\s*\(/.exec(trimmed);
      if (colMatch) {
        const colName = colMatch[1] ?? '';
        const builder = colMatch[2] ?? '';
        if (
          MONEY_COLUMN_RE.test(colName) &&
          /^(?:real|doublePrecision|float|double)$/i.test(builder)
        ) {
          pushFinding({
            ruleId: 'FLOAT_FOR_MONEY',
            severity: 'warning',
            message: `Drizzle column "${tableName}.${colName}" uses ${builder}() for monetary data.`,
            line: lineNum,
            snippet: trimmed,
            suggestion: 'Use numeric() / decimal() or integer() minor currency units.',
          });
        }
      }

      if (/\.references\s*\(/.test(lineText) && !hasIndexBuilder) {
        pushFinding({
          ruleId: 'FOREIGN_KEY_MISSING_INDEX',
          severity: 'warning',
          message: `Foreign key in Drizzle table "${tableName}" has no index() in table extra config.`,
          line: lineNum,
          snippet: trimmed,
          suggestion: 'Add an index() in the third argument callback of the Drizzle table.',
        });
      }
    }
  }

  return findings;
}
