import { describe, expect, it } from 'vitest';
import { analyzeDrizzleSchema } from '../src/analyzers/drizzle.js';
import { analyzePrismaSchema } from '../src/analyzers/prisma.js';

describe('analyzePrismaSchema', () => {
  it('flags missing @id, unindexed @relation FK, and Float for money', () => {
    const prisma = `
model Invoice {
  customerId Int
  customer   Customer @relation(fields: [customerId], references: [id])
  totalPrice Float
}
`;
    const findings = analyzePrismaSchema(prisma, 'schema.prisma');
    const ruleIds = findings.map((f) => f.ruleId);

    expect(ruleIds).toContain('MISSING_PRIMARY_KEY');
    expect(ruleIds).toContain('FOREIGN_KEY_MISSING_INDEX');
    expect(ruleIds).toContain('FLOAT_FOR_MONEY');
  });

  it('passes clean Prisma model with @id, @@index, and Decimal', () => {
    const prisma = `
model Invoice {
  id         Int      @id @default(autoincrement())
  customerId Int
  customer   Customer @relation(fields: [customerId], references: [id])
  totalPrice Decimal  @db.Decimal(12, 2)

  @@index([customerId])
}
`;
    const findings = analyzePrismaSchema(prisma, 'schema.prisma');
    expect(findings).toHaveLength(0);
  });
});

describe('analyzeDrizzleSchema', () => {
  it('flags missing primaryKey, real() for money, and unindexed references()', () => {
    const drizzle = `
import { pgTable, integer, real } from 'drizzle-orm/pg-core';

export const payments = pgTable('payments', {
  orderId: integer('order_id').references(() => orders.id),
  amount: real('amount').notNull(),
});
`;
    const findings = analyzeDrizzleSchema(drizzle, 'schema.ts');
    const ruleIds = findings.map((f) => f.ruleId);

    expect(ruleIds).toContain('MISSING_PRIMARY_KEY');
    expect(ruleIds).toContain('FOREIGN_KEY_MISSING_INDEX');
    expect(ruleIds).toContain('FLOAT_FOR_MONEY');
  });

  it('passes clean Drizzle table with serial PK, numeric(), and index()', () => {
    const drizzle = `
import { pgTable, serial, integer, numeric, index } from 'drizzle-orm/pg-core';

export const payments = pgTable('payments', {
  id: serial('id').primaryKey(),
  orderId: integer('order_id').references(() => orders.id),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
}, (t) => [index('idx_payments_order').on(t.orderId)]);
`;
    const findings = analyzeDrizzleSchema(drizzle, 'schema.ts');
    expect(findings).toHaveLength(0);
  });
});
