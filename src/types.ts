export type Severity = 'error' | 'warning' | 'info';

export type Dialect =
  | 'auto'
  | 'postgres'
  | 'mysql'
  | 'sqlite'
  | 'laravel'
  | 'prisma'
  | 'drizzle';

export type RuleId =
  | 'DROP_TABLE'
  | 'DROP_COLUMN'
  | 'TRUNCATE_TABLE'
  | 'RENAME_OBJECT'
  | 'ADD_NOT_NULL_WITHOUT_DEFAULT'
  | 'CREATE_INDEX_NOT_CONCURRENT'
  | 'DROP_INDEX_NOT_CONCURRENT'
  | 'ALTER_COLUMN_TYPE'
  | 'MISSING_PRIMARY_KEY'
  | 'FOREIGN_KEY_MISSING_INDEX'
  | 'FLOAT_FOR_MONEY'
  | 'MISSING_DOWN_MIGRATION'
  | 'NON_IDEMPOTENT_DDL'
  | 'DIFF_TABLE_REMOVED'
  | 'DIFF_COLUMN_REMOVED'
  | 'DIFF_COLUMN_TYPE_CHANGED'
  | 'DIFF_COLUMN_NOT_NULL_ADDED'
  | 'DIFF_INDEX_REMOVED';

export interface Finding {
  ruleId: RuleId;
  severity: Severity;
  message: string;
  file: string;
  line: number;
  column?: number;
  snippet?: string;
  suggestion?: string;
  dialect?: Dialect;
}

export interface ReportSummary {
  errors: number;
  warnings: number;
  infos: number;
}

export interface AuditReport {
  passed: boolean;
  filesScanned: number;
  findings: Finding[];
  summary: ReportSummary;
  dialectsDetected: Dialect[];
  durationMs: number;
}

export interface ColumnDef {
  name: string;
  type: string;
  nullable: boolean;
  hasDefault: boolean;
  isPrimaryKey: boolean;
  isForeignKey: boolean;
}

export interface TableDef {
  name: string;
  columns: Record<string, ColumnDef>;
  indexes: string[];
  foreignKeys: string[];
  hasPrimaryKey: boolean;
}

export interface SchemaSnapshot {
  tables: Record<string, TableDef>;
  dialect: Dialect;
}

export interface TableModification {
  table: string;
  addedColumns: string[];
  removedColumns: string[];
  changedColumns: Array<{
    name: string;
    beforeType: string;
    afterType: string;
    beforeNullable: boolean;
    afterNullable: boolean;
  }>;
  addedIndexes: string[];
  removedIndexes: string[];
}

export interface DiffReport {
  passed: boolean;
  addedTables: string[];
  removedTables: string[];
  modifiedTables: TableModification[];
  findings: Finding[];
  summary: ReportSummary;
}

export interface AuditOptions {
  cwd?: string;
  paths?: string[];
  dialect?: Dialect;
  strict?: boolean;
  ignoreRules?: string[];
}

export interface ProjectSummary {
  filesTotal: number;
  byDialect: Record<string, number>;
  tablesCount: number;
  findings: ReportSummary;
}
