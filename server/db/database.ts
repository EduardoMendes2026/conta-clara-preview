import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { randomId } from '../security/crypto.js';
import { logger } from '../security/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type AppDatabase = DatabaseSync;

export function createDatabase(dbPath: string): AppDatabase {
  if (dbPath !== ':memory:') {
    const absPath = path.resolve(dbPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    const db = new DatabaseSync(absPath);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    runMigrations(db);
    return db;
  }

  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  runMigrations(db);
  return db;
}

export function runMigrations(db: AppDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const localMigrationsDir = path.resolve(__dirname, 'migrations');
  const fallbackMigrationsDir = path.resolve(process.cwd(), 'server', 'db', 'migrations');
  const migrationsDir = fs.existsSync(localMigrationsDir) ? localMigrationsDir : fallbackMigrationsDir;
  if (!fs.existsSync(migrationsDir)) return;

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const appliedRows = db.prepare('SELECT id FROM _migrations').all() as Array<{ id: string }>;
  const applied = new Set(appliedRows.map((r) => r.id));

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    db.exec('BEGIN;');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO _migrations (id, applied_at) VALUES (?, ?)').run(file, new Date().toISOString());
      db.exec('COMMIT;');
      logger.info('Database', `Migration applied: ${file}`);
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }
}

export const DEFAULT_CATEGORIES: Array<{ name: string; type: 'INCOME' | 'EXPENSE'; color: string; icon: string }> = [
  { name: 'Mercado / Alimentação', type: 'EXPENSE', color: '#0F766E', icon: 'shopping-cart' },
  { name: 'Restaurante', type: 'EXPENSE', color: '#EA580C', icon: 'utensils' },
  { name: 'Transporte', type: 'EXPENSE', color: '#2563EB', icon: 'car' },
  { name: 'Moradia', type: 'EXPENSE', color: '#7C3AED', icon: 'home' },
  { name: 'Contas e Internet', type: 'EXPENSE', color: '#0284C7', icon: 'wifi' },
  { name: 'Saúde', type: 'EXPENSE', color: '#DC2626', icon: 'heart-pulse' },
  { name: 'Lazer', type: 'EXPENSE', color: '#DB2777', icon: 'sparkles' },
  { name: 'Educação', type: 'EXPENSE', color: '#4F46E5', icon: 'graduation-cap' },
  { name: 'Compras', type: 'EXPENSE', color: '#CA8A04', icon: 'shopping-bag' },
  { name: 'Outros', type: 'EXPENSE', color: '#64748B', icon: 'tag' },
  { name: 'Salário', type: 'INCOME', color: '#059669', icon: 'briefcase' },
  { name: 'Freelance / Extra', type: 'INCOME', color: '#10B981', icon: 'laptop' },
  { name: 'Investimentos', type: 'INCOME', color: '#0D9488', icon: 'trending-up' },
  { name: 'Reembolso', type: 'INCOME', color: '#14B8A6', icon: 'rotate-ccw' },
  { name: 'Outras Receitas', type: 'INCOME', color: '#64748B', icon: 'plus-circle' },
];

export function seedDefaultCategoriesForUser(db: AppDatabase, userId: string): void {
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO categories (id, user_id, name, type, color, icon, is_system, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)
  `);
  for (const cat of DEFAULT_CATEGORIES) {
    stmt.run(randomId(), userId, cat.name, cat.type, cat.color, cat.icon, now);
  }
}

export function writeAuditLog(
  db: AppDatabase,
  params: {
    userId?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    metadata?: Record<string, unknown>;
    ipHash?: string | null;
  }
): void {
  db.prepare(`
    INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, metadata_json, ip_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    randomId(),
    params.userId ?? null,
    params.action,
    params.entityType,
    params.entityId ?? null,
    params.metadata ? JSON.stringify(params.metadata) : null,
    params.ipHash ?? null,
    new Date().toISOString()
  );
}
