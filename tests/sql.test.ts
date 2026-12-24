import { describe, expect, it } from 'vitest';
import { analyzeSql } from '../src/analyzers/sql.js';

describe('analyzeSql', () => {
  it('flags destructive DDL statements (DROP TABLE, DROP COLUMN, TRUNCATE, RENAME)', () => {
    const sql = `
      DROP TABLE users;
      TRUNCATE TABLE audit_logs;
      ALTER TABLE orders DROP COLUMN legacy_code;
      ALTER TABLE orders RENAME COLUMN notes TO memo;
    `;
    const findings = analyzeSql(sql, '001.sql', 'postgres');
    const ruleIds = findings.map((f) => f.ruleId);

    expect(ruleIds).toContain('DROP_TABLE');
    expect(ruleIds).toContain('NON_IDEMPOTENT_DDL');
    expect(ruleIds).toContain('TRUNCATE_TABLE');
    expect(ruleIds).toContain('DROP_COLUMN');
    expect(ruleIds).toContain('RENAME_OBJECT');
  });

  it('flags ADD NOT NULL without DEFAULT and ALTER COLUMN TYPE', () => {
    const sql = `
      ALTER TABLE customers ADD COLUMN phone VARCHAR(20) NOT NULL;
      ALTER TABLE customers ALTER COLUMN status TYPE VARCHAR(50);
    `;
    const findings = analyzeSql(sql, '002.sql', 'postgres');
    expect(findings.map((f) => f.ruleId)).toEqual(
      expect.arrayContaining(['ADD_NOT_NULL_WITHOUT_DEFAULT', 'ALTER_COLUMN_TYPE']),
    );
  });

  it('allows ADD NOT NULL when a DEFAULT is provided', () => {
    const sql = `ALTER TABLE customers ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT true;`;
    const findings = analyzeSql(sql, '003.sql', 'postgres');
    expect(findings.some((f) => f.ruleId === 'ADD_NOT_NULL_WITHOUT_DEFAULT')).toBe(false);
  });

  it('flags non-concurrent CREATE INDEX and DROP INDEX in Postgres only', () => {
    const sql = `
      CREATE INDEX idx_orders_user ON orders (user_id);
      DROP INDEX idx_orders_old;
    `;
    const pgFindings = analyzeSql(sql, '004.sql', 'postgres');
    expect(pgFindings.map((f) => f.ruleId)).toEqual(
      expect.arrayContaining(['CREATE_INDEX_NOT_CONCURRENT', 'DROP_INDEX_NOT_CONCURRENT']),
    );

    const mysqlFindings = analyzeSql(sql, '004.sql', 'mysql');
    expect(mysqlFindings.some((f) => f.ruleId === 'CREATE_INDEX_NOT_CONCURRENT')).toBe(false);
  });

  it('passes CREATE INDEX CONCURRENTLY and DROP INDEX CONCURRENTLY', () => {
    const sql = `
      CREATE INDEX CONCURRENTLY idx_orders_user ON orders (user_id);
      DROP INDEX CONCURRENTLY IF EXISTS idx_orders_old;
    `;
    const findings = analyzeSql(sql, '005.sql', 'postgres');
    expect(findings).toHaveLength(0);
  });

  it('flags missing primary key, unindexed foreign key, and FLOAT for money', () => {
    const sql = `
      CREATE TABLE IF NOT EXISTS invoice_items (
        invoice_id BIGINT NOT NULL REFERENCES invoices(id),
        unit_price FLOAT NOT NULL
      );
    `;
    const findings = analyzeSql(sql, '006.sql', 'postgres');
    const ruleIds = findings.map((f) => f.ruleId);

    expect(ruleIds).toContain('MISSING_PRIMARY_KEY');
    expect(ruleIds).toContain('FOREIGN_KEY_MISSING_INDEX');
    expect(ruleIds).toContain('FLOAT_FOR_MONEY');
  });

  it('passes clean idempotent table with PK, indexed FK, and NUMERIC money column', () => {
    const sql = `
      CREATE TABLE IF NOT EXISTS invoices (
        id BIGSERIAL PRIMARY KEY,
        customer_id BIGINT NOT NULL REFERENCES customers(id),
        total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00
      );
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_invoices_customer ON invoices (customer_id);
    `;
    const findings = analyzeSql(sql, '007.sql', 'postgres');
    expect(findings).toHaveLength(0);
  });

  it('respects inline schemapilot-ignore directives and skips comments', () => {
    const sql = `
      -- DROP TABLE should_not_trigger;
      -- schemapilot-ignore DROP_TABLE, NON_IDEMPOTENT_DDL
      DROP TABLE legacy_cache;
      CREATE INDEX idx_temp ON orders (status); -- schemapilot-ignore CREATE_INDEX_NOT_CONCURRENT
    `;
    const findings = analyzeSql(sql, '008.sql', 'postgres');
    expect(findings).toHaveLength(0);
  });
});
