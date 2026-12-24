import { describe, expect, it } from 'vitest';
import { diffSchemas } from '../src/diff.js';

describe('diffSchemas', () => {
  it('detects removed table, removed column, type change, NOT NULL tightening, and removed index in SQL', () => {
    const before = `
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        email VARCHAR(255) NOT NULL,
        bio TEXT,
        age INT NOT NULL
      );
      CREATE INDEX idx_users_email ON users (email);
      CREATE TABLE sessions (
        id BIGSERIAL PRIMARY KEY
      );
    `;
    const after = `
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        email TEXT NOT NULL,
        bio TEXT NOT NULL
      );
    `;

    const diff = diffSchemas(before, after, 'v1.sql', 'v2.sql');
    expect(diff.passed).toBe(false);
    expect(diff.removedTables).toEqual(['sessions']);
    expect(diff.findings.map((f) => f.ruleId)).toEqual(
      expect.arrayContaining([
        'DIFF_TABLE_REMOVED',
        'DIFF_COLUMN_TYPE_CHANGED',
        'DIFF_COLUMN_NOT_NULL_ADDED',
        'DIFF_COLUMN_REMOVED',
        'DIFF_INDEX_REMOVED',
      ]),
    );
  });

  it('passes safe additive SQL changes (new table + nullable/default column)', () => {
    const before = `
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        email VARCHAR(255) NOT NULL
      );
    `;
    const after = `
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        email VARCHAR(255) NOT NULL,
        display_name VARCHAR(120),
        role VARCHAR(32) NOT NULL DEFAULT 'member'
      );
      CREATE TABLE teams (
        id BIGSERIAL PRIMARY KEY,
        name VARCHAR(100) NOT NULL
      );
    `;

    const diff = diffSchemas(before, after, 'v1.sql', 'v2.sql');
    expect(diff.passed).toBe(true);
    expect(diff.addedTables).toEqual(['teams']);
    expect(diff.findings).toHaveLength(0);
  });

  it('detects breaking drift in Prisma schemas', () => {
    const before = `
model User {
  id    Int     @id
  email String
  phone String?
}
`;
    const after = `
model User {
  id    Int    @id
  email Int
  role  String
}
`;

    const diff = diffSchemas(before, after, 'before.prisma', 'after.prisma');
    expect(diff.passed).toBe(false);
    const rules = diff.findings.map((f) => f.ruleId);
    expect(rules).toContain('DIFF_COLUMN_TYPE_CHANGED');
    expect(rules).toContain('DIFF_COLUMN_REMOVED');
    expect(rules).toContain('ADD_NOT_NULL_WITHOUT_DEFAULT');
  });
});
