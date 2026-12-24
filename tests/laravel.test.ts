import { describe, expect, it } from 'vitest';
import { analyzeLaravelMigration } from '../src/analyzers/laravel.js';

describe('analyzeLaravelMigration', () => {
  it('flags destructive operations and missing down()', () => {
    const php = `<?php
use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Database\\Schema\\Blueprint;
use Illuminate\\Support\\Facades\\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::dropIfExists('temp_logs');
        Schema::table('users', function (Blueprint $table) {
            $table->dropColumn('legacy_pin');
            $table->renameColumn('phone', 'mobile');
        });
    }
};
`;
    const findings = analyzeLaravelMigration(php, '2026_01_01_drop.php');
    const ruleIds = findings.map((f) => f.ruleId);

    expect(ruleIds).toContain('DROP_TABLE');
    expect(ruleIds).toContain('DROP_COLUMN');
    expect(ruleIds).toContain('RENAME_OBJECT');
    expect(ruleIds).toContain('MISSING_DOWN_MIGRATION');
  });

  it('flags Schema::table non-nullable column without default, ->change(), and float money', () => {
    const php = `<?php
return new class extends Migration {
    public function up(): void
    {
        Schema::table('orders', function (Blueprint $table) {
            $table->string('tracking_code');
            $table->float('total_amount');
            $table->string('status', 64)->change();
        });
    }
    public function down(): void
    {
        // rollback
    }
};
`;
    const findings = analyzeLaravelMigration(php, '2026_01_02_alter.php');
    const ruleIds = findings.map((f) => f.ruleId);

    expect(ruleIds).toContain('ADD_NOT_NULL_WITHOUT_DEFAULT');
    expect(ruleIds).toContain('FLOAT_FOR_MONEY');
    expect(ruleIds).toContain('ALTER_COLUMN_TYPE');
    expect(ruleIds).toContain('MISSING_DOWN_MIGRATION');
  });

  it('flags Schema::create without primary key and unindexed foreignId', () => {
    const php = `<?php
return new class extends Migration {
    public function up(): void
    {
        Schema::create('audit_events', function (Blueprint $table) {
            $table->foreignId('user_id');
            $table->string('event');
        });
    }
    public function down(): void
    {
        Schema::dropIfExists('audit_events');
    }
};
`;
    const findings = analyzeLaravelMigration(php, '2026_01_03_create.php');
    const ruleIds = findings.map((f) => f.ruleId);

    expect(ruleIds).toContain('MISSING_PRIMARY_KEY');
    expect(ruleIds).toContain('FOREIGN_KEY_MISSING_INDEX');
  });

  it('passes clean safe Laravel migration with nullable/default, decimal, and constrained FK', () => {
    const php = `<?php
return new class extends Migration {
    public function up(): void
    {
        Schema::create('invoices', function (Blueprint $table) {
            $table->id();
            $table->foreignId('customer_id')->constrained();
            $table->decimal('total_amount', 12, 2)->default(0);
            $table->timestamps();
        });
    }
    public function down(): void
    {
        // schemapilot-ignore DROP_TABLE
        Schema::dropIfExists('invoices');
    }
};
`;
    const findings = analyzeLaravelMigration(php, '2026_01_04_safe.php');
    expect(findings).toHaveLength(0);
  });
});
