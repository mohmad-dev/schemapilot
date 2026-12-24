import type { AuditReport, DiffReport, Finding, ProjectSummary } from './types.js';

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
};

function colorize(text: string, code: string, useColor: boolean): string {
  return useColor ? `${code}${text}${ANSI.reset}` : text;
}

function severityColor(severity: Finding['severity']): string {
  if (severity === 'error') return ANSI.red;
  if (severity === 'warning') return ANSI.yellow;
  return ANSI.cyan;
}

export function formatReport(
  report: AuditReport,
  format: 'pretty' | 'json' | 'sarif' = 'pretty',
  options: { color?: boolean } = {},
): string {
  if (format === 'json') {
    return JSON.stringify(report, null, 2);
  }

  if (format === 'sarif') {
    const ruleMap = new Map<string, { id: string; shortDescription: { text: string } }>();
    for (const f of report.findings) {
      if (!ruleMap.has(f.ruleId)) {
        ruleMap.set(f.ruleId, {
          id: f.ruleId,
          shortDescription: { text: f.ruleId.replace(/_/g, ' ') },
        });
      }
    }

    const sarif = {
      $schema:
        'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json',
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: 'SchemaPilot',
              version: '1.0.0',
              informationUri: 'https://github.com/mohmad-dev/schemapilot',
              rules: Array.from(ruleMap.values()),
            },
          },
          results: report.findings.map((f) => ({
            ruleId: f.ruleId,
            level: f.severity === 'error' ? 'error' : f.severity === 'warning' ? 'warning' : 'note',
            message: {
              text: f.suggestion ? `${f.message} Suggestion: ${f.suggestion}` : f.message,
            },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: f.file },
                  region: {
                    startLine: Math.max(1, f.line),
                    startColumn: Math.max(1, f.column ?? 1),
                  },
                },
              },
            ],
          })),
        },
      ],
    };

    return JSON.stringify(sarif, null, 2);
  }

  const useColor = options.color ?? true;
  const lines: string[] = [];

  lines.push(colorize('SchemaPilot Migration & Schema Audit', ANSI.bold, useColor));
  lines.push(
    `Scanned ${report.filesScanned} file(s) in ${report.durationMs}ms` +
      (report.dialectsDetected.length > 0
        ? ` [${report.dialectsDetected.join(', ')}]`
        : ''),
  );
  lines.push('');

  if (report.findings.length === 0) {
    lines.push(colorize('PASS: No schema or migration issues found.', ANSI.green, useColor));
    return lines.join('\n');
  }

  for (const f of report.findings) {
    const sevLabel = colorize(f.severity.toUpperCase(), severityColor(f.severity), useColor);
    const loc = `${f.file}:${f.line}`;
    lines.push(`${sevLabel} [${f.ruleId}] ${loc}`);
    lines.push(`  ${f.message}`);
    if (f.snippet) {
      lines.push(colorize(`  > ${f.snippet}`, ANSI.dim, useColor));
    }
    if (f.suggestion) {
      lines.push(colorize(`  Fix: ${f.suggestion}`, ANSI.cyan, useColor));
    }
  }

  lines.push('');
  const statusLine = report.passed
    ? colorize('PASS', ANSI.green, useColor)
    : colorize('FAIL', ANSI.red, useColor);
  lines.push(
    `${statusLine} — ${report.summary.errors} error(s), ${report.summary.warnings} warning(s), ${report.summary.infos} info(s)`,
  );

  return lines.join('\n');
}

export function formatDiffReport(
  report: DiffReport,
  format: 'pretty' | 'json' = 'pretty',
  options: { color?: boolean } = {},
): string {
  if (format === 'json') {
    return JSON.stringify(report, null, 2);
  }

  const useColor = options.color ?? true;
  const lines: string[] = [];
  lines.push(colorize('SchemaPilot Schema Diff', ANSI.bold, useColor));
  lines.push(
    `Added tables: ${report.addedTables.length}, Removed tables: ${report.removedTables.length}, Modified tables: ${report.modifiedTables.length}`,
  );
  lines.push('');

  if (report.findings.length === 0) {
    lines.push(colorize('PASS: No breaking schema drift detected.', ANSI.green, useColor));
    return lines.join('\n');
  }

  for (const f of report.findings) {
    const sevLabel = colorize(f.severity.toUpperCase(), severityColor(f.severity), useColor);
    lines.push(`${sevLabel} [${f.ruleId}] ${f.message}`);
    if (f.suggestion) {
      lines.push(colorize(`  Fix: ${f.suggestion}`, ANSI.cyan, useColor));
    }
  }

  lines.push('');
  const status = report.passed
    ? colorize('PASS', ANSI.green, useColor)
    : colorize('FAIL', ANSI.red, useColor);
  lines.push(
    `${status} — ${report.summary.errors} error(s), ${report.summary.warnings} warning(s), ${report.summary.infos} info(s)`,
  );
  return lines.join('\n');
}

export function formatSummary(summary: ProjectSummary): string {
  const lines = [
    'SchemaPilot Project Summary',
    `Files discovered: ${summary.filesTotal}`,
    `Tables/Models detected: ${summary.tablesCount}`,
    `By dialect: ${
      Object.keys(summary.byDialect).length > 0
        ? Object.entries(summary.byDialect)
            .map(([k, v]) => `${k}=${v}`)
            .join(', ')
        : 'none'
    }`,
    `Findings: ${summary.findings.errors} error(s), ${summary.findings.warnings} warning(s), ${summary.findings.infos} info(s)`,
  ];
  return lines.join('\n');
}
