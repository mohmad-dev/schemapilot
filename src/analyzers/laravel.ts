import { buildIgnoreIndex, isLineIgnored } from '../ignore.js';
import type { Finding } from '../types.js';

const MONEY_COLUMN_RE =
  /(?:^|_)(?:price|amount|total|balance|salary|cost|fee|tax|subtotal|discount)(?:$|_)/i;

export function analyzeLaravelMigration(content: string, file: string): Finding[] {
  const findings: Finding[] = [];
  const ignoreIndex = buildIgnoreIndex(content);
  const lines = content.split(/\r?\n/);

  const pushFinding = (finding: Omit<Finding, 'file' | 'dialect'>) => {
    if (isLineIgnored(ignoreIndex, finding.line, finding.ruleId)) return;
    findings.push({
      ...finding,
      file,
      dialect: 'laravel',
    });
  };

  let inSchemaTable = false;
  let inSchemaCreate = false;
  let currentCreateLine = 0;
  let currentCreateHasPk = false;
  let braceDepth = 0;
  let schemaBlockStartDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const lineNum = i + 1;
    const trimmed = line.trim();

    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) {
      continue;
    }

    if (/Schema::(?:drop|dropIfExists)\s*\(/i.test(line)) {
      pushFinding({
        ruleId: 'DROP_TABLE',
        severity: 'error',
        message: 'Schema::drop/dropIfExists destroys table data and breaks running requests.',
        line: lineNum,
        snippet: trimmed,
        suggestion: 'Deprecate table usage in code before removing the table in a later deploy.',
      });
    }

    if (/->dropColumn\s*\(/i.test(line)) {
      pushFinding({
        ruleId: 'DROP_COLUMN',
        severity: 'error',
        message: 'dropColumn() can break active queries or cached Eloquent models during rollout.',
        line: lineNum,
        snippet: trimmed,
        suggestion: 'Remove model/query references first, then drop the column in a subsequent release.',
      });
    }

    if (/Schema::rename\s*\(|->renameColumn\s*\(/i.test(line)) {
      pushFinding({
        ruleId: 'RENAME_OBJECT',
        severity: 'error',
        message: 'Renaming tables or columns breaks older app pods/workers during deployment.',
        line: lineNum,
        snippet: trimmed,
        suggestion: 'Add the new column/table, backfill data, switch reads/writes, then drop the old one.',
      });
    }

    if (/->truncate\s*\(|DB::(?:statement|unprepared)\s*\([^)]*TRUNCATE/i.test(line)) {
      pushFinding({
        ruleId: 'TRUNCATE_TABLE',
        severity: 'error',
        message: 'TRUNCATE removes all rows and acquires heavy table locks.',
        line: lineNum,
        snippet: trimmed,
        suggestion: 'Avoid truncating tables inside migrations.',
      });
    }

    if (/->change\s*\(/i.test(line)) {
      pushFinding({
        ruleId: 'ALTER_COLUMN_TYPE',
        severity: 'warning',
        message: '->change() alters column definition and may lock or rewrite the table.',
        line: lineNum,
        snippet: trimmed,
        suggestion: 'Verify lock impact on large tables or use an expand-and-contract column migration.',
      });
    }

    const floatMatch = /->(?:float|double)\s*\(\s*['"]([^'"]+)['"]/i.exec(line);
    if (floatMatch) {
      const colName = floatMatch[1] ?? '';
      if (MONEY_COLUMN_RE.test(colName)) {
        pushFinding({
          ruleId: 'FLOAT_FOR_MONEY',
          severity: 'warning',
          message: `Column "${colName}" uses float/double for monetary data.`,
          line: lineNum,
          snippet: trimmed,
          suggestion: `Use ->decimal('${colName}', 12, 2) or store integer minor units.`,
        });
      }
    }

    if (/->foreignId\s*\(/i.test(line) && !/->(?:constrained|index|unique|primary)\s*\(/i.test(line)) {
      pushFinding({
        ruleId: 'FOREIGN_KEY_MISSING_INDEX',
        severity: 'warning',
        message: 'foreignId() without ->constrained() or ->index() creates an unindexed relation column.',
        line: lineNum,
        snippet: trimmed,
        suggestion: 'Chain ->constrained() or ->index() so joins and cascades remain fast.',
      });
    }

    // Track Schema::create / Schema::table blocks
    if (/Schema::create\s*\(/i.test(line)) {
      inSchemaCreate = true;
      currentCreateLine = lineNum;
      currentCreateHasPk = false;
      schemaBlockStartDepth = braceDepth;
    } else if (/Schema::table\s*\(/i.test(line)) {
      inSchemaTable = true;
      schemaBlockStartDepth = braceDepth;
    }

    if (inSchemaCreate) {
      if (/->(?:id|bigIncrements|increments|primary)\s*\(/i.test(line)) {
        currentCreateHasPk = true;
      }
    }

    if (inSchemaTable) {
      const addColMatch =
        /\$table->(?:string|integer|bigInteger|boolean|text|dateTime|timestamp|decimal|uuid|json)\s*\(\s*['"]([^'"]+)['"]/i.exec(
          line,
        );
      if (
        addColMatch &&
        !/->nullable\s*\(/i.test(line) &&
        !/->default\s*\(/i.test(line) &&
        !/->useCurrent\s*\(/i.test(line) &&
        !/->change\s*\(/i.test(line)
      ) {
        const colName = addColMatch[1] ?? '';
        pushFinding({
          ruleId: 'ADD_NOT_NULL_WITHOUT_DEFAULT',
          severity: 'error',
          message: `Adding non-nullable column "${colName}" without ->nullable() or ->default() fails on populated tables.`,
          line: lineNum,
          snippet: trimmed,
          suggestion: 'Add ->nullable() or ->default(...) when altering existing tables.',
        });
      }
    }

    // Update brace depth
    for (const ch of line) {
      if (ch === '{') braceDepth++;
      else if (ch === '}') braceDepth--;
    }

    if (inSchemaCreate && braceDepth <= schemaBlockStartDepth && /\}\s*\)\s*;/.test(line)) {
      if (!currentCreateHasPk) {
        pushFinding({
          ruleId: 'MISSING_PRIMARY_KEY',
          severity: 'warning',
          message: 'Schema::create() block defines no primary key ($table->id() or ->primary()).',
          line: currentCreateLine,
          snippet: (lines[currentCreateLine - 1] ?? '').trim(),
          suggestion: 'Add $table->id() or $table->uuid("id")->primary().',
        });
      }
      inSchemaCreate = false;
    }

    if (inSchemaTable && braceDepth <= schemaBlockStartDepth && /\}\s*\)\s*;/.test(line)) {
      inSchemaTable = false;
    }
  }

  // Check for missing or empty down() method when up() exists
  const upMatch = /function\s+up\s*\(/i.exec(content);
  if (upMatch) {
    const downMatch = /public\s+function\s+down\s*\([^)]*\)\s*(?::\s*void\s*)?\{([\s\S]*?)\}/i.exec(
      content,
    );
    if (!downMatch) {
      const upLine = content.slice(0, upMatch.index).split(/\r?\n/).length;
      pushFinding({
        ruleId: 'MISSING_DOWN_MIGRATION',
        severity: 'info',
        message: 'Migration defines up() without a rollback down() method.',
        line: upLine,
        snippet: 'public function up()',
        suggestion: 'Implement down() to allow safe rollbacks.',
      });
    } else {
      const bodyWithoutComments = (downMatch[1] ?? '')
        .replace(/\/\/.*$/gm, '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .trim();
      if (bodyWithoutComments.length === 0) {
        const downLine = content.slice(0, downMatch.index).split(/\r?\n/).length;
        pushFinding({
          ruleId: 'MISSING_DOWN_MIGRATION',
          severity: 'info',
          message: 'Migration down() method is empty.',
          line: downLine,
          snippet: 'public function down()',
          suggestion: 'Add rollback logic inside down() or document why rollback is irreversible.',
        });
      }
    }
  }

  return findings;
}
