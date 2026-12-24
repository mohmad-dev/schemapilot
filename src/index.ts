export type {
  AuditOptions,
  AuditReport,
  ColumnDef,
  Dialect,
  DiffReport,
  Finding,
  ProjectSummary,
  ReportSummary,
  RuleId,
  SchemaSnapshot,
  Severity,
  TableDef,
  TableModification,
} from './types.js';

export { analyzeSql, parseSqlSnapshot } from './analyzers/sql.js';
export { analyzeLaravelMigration } from './analyzers/laravel.js';
export { analyzePrismaSchema, parsePrismaSnapshot } from './analyzers/prisma.js';
export { analyzeDrizzleSchema } from './analyzers/drizzle.js';
export { diffSchemas } from './diff.js';
export { auditProject, discoverSchemaFiles, summarizeProject } from './audit.js';
export { formatDiffReport, formatReport, formatSummary } from './formatters.js';
export { buildIgnoreIndex, isLineIgnored } from './ignore.js';
