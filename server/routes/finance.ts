import { Router } from 'express';
import { z } from 'zod';
import type { AppDatabase } from '../db/database.js';
import { writeAuditLog } from '../db/database.js';
import { randomId } from '../security/crypto.js';
import { parseCurrencyToCents } from '../../shared/format.js';
import {
  createTransaction,
  getAccountsWithBalances,
  getDashboardSummary,
  getTransactionById,
  listTransactions,
  mapBudgetRow,
  mapRecurringRow,
  materializeRecurringRulesForUser,
  undoLastTransactionChange,
  updateTransaction,
} from '../services/finance.js';

const accountSchema = z.object({
  name: z.string().trim().min(2, 'Informe o nome da conta.').max(80),
  type: z.enum(['CHECKING', 'SAVINGS', 'CREDIT_CARD', 'WALLET', 'INVESTMENT']),
  institution: z.string().trim().max(80).nullable().optional(),
  initialBalanceCents: z.number().int().min(-100_000_000_000).max(100_000_000_000).default(0),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#0F766E'),
});

const categorySchema = z.object({
  name: z.string().trim().min(2, 'Informe o nome da categoria.').max(60),
  type: z.enum(['INCOME', 'EXPENSE']),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#0F766E'),
  icon: z.string().trim().max(32).default('tag'),
});

const transactionCreateSchema = z.object({
  type: z.enum(['INCOME', 'EXPENSE']),
  amountCents: z.number().int().positive('O valor deve ser maior que zero.').max(100_000_000_000),
  description: z.string().trim().min(1, 'Informe uma descrição.').max(160),
  occurredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar no formato AAAA-MM-DD.'),
  categoryId: z.string().nullable().optional(),
  accountId: z.string().nullable().optional(),
  paymentMethod: z
    .enum(['PIX', 'CREDIT_CARD', 'DEBIT_CARD', 'CARD', 'CASH', 'BOLETO', 'TRANSFER', 'OTHER'])
    .default('OTHER'),
  status: z.enum(['CONFIRMED', 'PENDING', 'REJECTED', 'REVERSED']).default('CONFIRMED'),
  installments: z.number().int().min(1).max(48).default(1),
  idempotencyKey: z.string().max(120).optional(),
});

const transactionUpdateSchema = z.object({
  type: z.enum(['INCOME', 'EXPENSE']).optional(),
  amountCents: z.number().int().positive().max(100_000_000_000).optional(),
  description: z.string().trim().min(1).max(160).optional(),
  occurredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  categoryId: z.string().nullable().optional(),
  accountId: z.string().nullable().optional(),
  paymentMethod: z.enum(['PIX', 'CREDIT_CARD', 'DEBIT_CARD', 'CARD', 'CASH', 'BOLETO', 'TRANSFER', 'OTHER']).optional(),
  status: z.enum(['CONFIRMED', 'PENDING', 'REJECTED', 'REVERSED']).optional(),
});

const recurringSchema = z.object({
  type: z.enum(['INCOME', 'EXPENSE']),
  amountCents: z.number().int().positive().max(100_000_000_000),
  description: z.string().trim().min(2).max(120),
  categoryId: z.string().nullable().optional(),
  accountId: z.string().nullable().optional(),
  paymentMethod: z
    .enum(['PIX', 'CREDIT_CARD', 'DEBIT_CARD', 'CARD', 'CASH', 'BOLETO', 'TRANSFER', 'OTHER'])
    .default('OTHER'),
  frequency: z.enum(['WEEKLY', 'MONTHLY', 'YEARLY']).default('MONTHLY'),
  dayOfMonth: z.number().int().min(1).max(28).default(5),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

const budgetSchema = z.object({
  categoryId: z.string().min(1),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  limitCents: z.number().int().positive().max(100_000_000_000),
  alertThresholdPct: z.number().int().min(10).max(100).default(80),
});

const goalSchema = z.object({
  name: z.string().trim().min(2).max(100),
  targetCents: z.number().int().positive().max(100_000_000_000),
  currentCents: z.number().int().min(0).max(100_000_000_000).default(0),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

function escapeCsvField(val: string | number | null | undefined): string {
  const s = val === null || val === undefined ? '' : String(val);
  // Protect against CSV formula injection in spreadsheet apps
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function createFinanceRouter(db: AppDatabase) {
  const router = Router();

  // Dashboard
  router.get('/dashboard', (req, res) => {
    const month = typeof req.query.month === 'string' ? req.query.month : undefined;
    const summary = getDashboardSummary(db, req.auth!.userId, req.auth!.timezone, month);
    res.json(summary);
  });

  // Accounts
  router.get('/accounts', (req, res) => {
    res.json({ accounts: getAccountsWithBalances(db, req.auth!.userId) });
  });

  router.post('/accounts', (req, res) => {
    const parsed = accountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
      return;
    }
    const id = randomId();
    const now = new Date().toISOString();
    const d = parsed.data;
    db.prepare(
      `INSERT INTO accounts (id, user_id, name, type, institution, initial_balance_cents, color, is_demo, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).run(id, req.auth!.userId, d.name, d.type, d.institution ?? null, d.initialBalanceCents, d.color, now, now);

    writeAuditLog(db, { userId: req.auth!.userId, action: 'ACCOUNT_CREATED', entityType: 'account', entityId: id });
    res.status(201).json({ accounts: getAccountsWithBalances(db, req.auth!.userId), createdId: id });
  });

  router.delete('/accounts/:id', (req, res) => {
    const result = db.prepare('DELETE FROM accounts WHERE id = ? AND user_id = ?').run(req.params.id, req.auth!.userId);
    if (!result.changes) {
      res.status(404).json({ error: 'Conta não encontrada.' });
      return;
    }
    res.json({ ok: true });
  });

  // Categories
  router.get('/categories', (req, res) => {
    const rows = db
      .prepare('SELECT * FROM categories WHERE user_id = ? ORDER BY type ASC, name ASC')
      .all(req.auth!.userId) as Array<Record<string, unknown>>;
    res.json({
      categories: rows.map((r) => ({
        id: String(r.id),
        userId: String(r.user_id),
        name: String(r.name),
        type: r.type,
        color: String(r.color),
        icon: String(r.icon),
        isSystem: Boolean(r.is_system),
        createdAt: String(r.created_at),
      })),
    });
  });

  router.post('/categories', (req, res) => {
    const parsed = categorySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
      return;
    }
    const id = randomId();
    const d = parsed.data;
    try {
      db.prepare(
        `INSERT INTO categories (id, user_id, name, type, color, icon, is_system, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
      ).run(id, req.auth!.userId, d.name, d.type, d.color, d.icon, new Date().toISOString());
    } catch {
      res.status(409).json({ error: 'Já existe uma categoria com esse nome e tipo.' });
      return;
    }
    res.status(201).json({ id });
  });

  router.patch('/categories/:id', (req, res) => {
    const parsed = categorySchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Dados inválidos.' });
      return;
    }
    const existing = db
      .prepare('SELECT * FROM categories WHERE id = ? AND user_id = ?')
      .get(req.params.id, req.auth!.userId) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Categoria não encontrada.' });
      return;
    }
    db.prepare('UPDATE categories SET name = ?, color = ?, icon = ? WHERE id = ? AND user_id = ?').run(
      parsed.data.name ?? String(existing.name),
      parsed.data.color ?? String(existing.color),
      parsed.data.icon ?? String(existing.icon),
      req.params.id,
      req.auth!.userId
    );
    res.json({ ok: true });
  });

  router.delete('/categories/:id', (req, res) => {
    const result = db.prepare('DELETE FROM categories WHERE id = ? AND user_id = ?').run(req.params.id, req.auth!.userId);
    if (!result.changes) {
      res.status(404).json({ error: 'Categoria não encontrada.' });
      return;
    }
    res.json({ ok: true });
  });

  // Transactions
  router.get('/transactions', (req, res) => {
    materializeRecurringRulesForUser(db, req.auth!.userId, req.auth!.timezone);
    const transactions = listTransactions(db, req.auth!.userId, {
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
      categoryId: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
      accountId: typeof req.query.accountId === 'string' ? req.query.accountId : undefined,
      paymentMethod: typeof req.query.paymentMethod === 'string' ? req.query.paymentMethod : undefined,
      origin: typeof req.query.origin === 'string' ? req.query.origin : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      type: typeof req.query.type === 'string' ? req.query.type : undefined,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
    });
    res.json({ transactions });
  });

  router.post('/transactions', (req, res) => {
    const parsed = transactionCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
      return;
    }
    try {
      const created = createTransaction(db, {
        ...parsed.data,
        userId: req.auth!.userId,
        origin: 'APP',
      });
      res.status(201).json({ transaction: created[0], transactions: created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao criar lançamento.' });
    }
  });

  router.patch('/transactions/:id', (req, res) => {
    const parsed = transactionUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
      return;
    }
    try {
      const updated = updateTransaction(db, req.auth!.userId, req.params.id, parsed.data, 'APP');
      if (!updated) {
        res.status(404).json({ error: 'Lançamento não encontrado.' });
        return;
      }
      if (parsed.data.status === 'CONFIRMED' || parsed.data.status === 'REJECTED') {
        db.prepare(
          "UPDATE pending_confirmations SET status = ?, resolved_at = ? WHERE transaction_id = ? AND user_id = ? AND status = 'OPEN'"
        ).run(
          parsed.data.status === 'CONFIRMED' ? 'RESOLVED' : 'CANCELLED',
          new Date().toISOString(),
          req.params.id,
          req.auth!.userId
        );
      }
      res.json({ transaction: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao atualizar lançamento.' });
    }
  });

  router.post('/transactions/:id/undo', (req, res) => {
    const updated = undoLastTransactionChange(db, req.auth!.userId, req.params.id, 'APP');
    if (!updated) {
      res.status(404).json({ error: 'Lançamento não encontrado.' });
      return;
    }
    res.json({ transaction: updated });
  });

  router.get('/transactions/:id/history', (req, res) => {
    const tx = getTransactionById(db, req.auth!.userId, req.params.id);
    if (!tx) {
      res.status(404).json({ error: 'Lançamento não encontrado.' });
      return;
    }
    const rows = db
      .prepare(
        `SELECT * FROM transaction_history
         WHERE transaction_id = ? AND user_id = ?
         ORDER BY created_at DESC LIMIT 50`
      )
      .all(req.params.id, req.auth!.userId) as Array<Record<string, unknown>>;

    res.json({
      history: rows.map((r) => ({
        id: String(r.id),
        transactionId: String(r.transaction_id),
        action: String(r.action),
        changedFields: JSON.parse(String(r.changed_fields_json || '{}')),
        previousSnapshot: r.previous_snapshot_json ? JSON.parse(String(r.previous_snapshot_json)) : null,
        newSnapshot: r.new_snapshot_json ? JSON.parse(String(r.new_snapshot_json)) : null,
        source: String(r.source),
        createdAt: String(r.created_at),
      })),
    });
  });

  router.delete('/transactions/:id', (req, res) => {
    const result = db
      .prepare('DELETE FROM transactions WHERE id = ? AND user_id = ?')
      .run(req.params.id, req.auth!.userId);
    if (!result.changes) {
      res.status(404).json({ error: 'Lançamento não encontrado.' });
      return;
    }
    writeAuditLog(db, {
      userId: req.auth!.userId,
      action: 'TRANSACTION_DELETED',
      entityType: 'transaction',
      entityId: req.params.id,
    });
    res.json({ ok: true });
  });

  // CSV Export
  router.get('/transactions/export/csv', (req, res) => {
    const txs = listTransactions(db, req.auth!.userId, { limit: 500 });
    const header = ['data', 'tipo', 'descricao', 'valor_brl', 'categoria', 'conta', 'forma_pagamento', 'origem', 'status'];
    const lines = [
      header.join(','),
      ...txs.map((t) =>
        [
          t.occurredOn,
          t.type === 'INCOME' ? 'RECEITA' : 'DESPESA',
          t.description,
          (t.amountCents / 100).toFixed(2),
          t.categoryName || '',
          t.accountName || '',
          t.paymentMethod,
          t.origin,
          t.status,
        ]
          .map(escapeCsvField)
          .join(',')
      ),
    ];

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="conta-clara-lancamentos.csv"');
    res.send('\uFEFF' + lines.join('\n'));
  });

  // CSV Import
  router.post('/transactions/import/csv', (req, res) => {
    const csvText = typeof req.body?.csv === 'string' ? req.body.csv : '';
    if (!csvText.trim() || csvText.length > 1_500_000) {
      res.status(400).json({ error: 'Envie um conteúdo CSV válido (até 1,5 MB).' });
      return;
    }

    const lines = csvText
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .map((l: string) => l.trim())
      .filter(Boolean);

    if (lines.length < 2) {
      res.status(400).json({ error: 'O CSV precisa conter cabeçalho e ao menos uma linha de dados.' });
      return;
    }

    const delimiter = lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
    const headers = parseCsvLine(lines[0], delimiter).map((h) => h.toLowerCase());
    const idxDate = headers.findIndex((h) => /data|date/.test(h));
    const idxType = headers.findIndex((h) => /tipo|type/.test(h));
    const idxDesc = headers.findIndex((h) => /desc|historico/.test(h));
    const idxAmount = headers.findIndex((h) => /valor|amount/.test(h));
    const idxCat = headers.findIndex((h) => /categ/.test(h));

    if (idxDate === -1 || idxDesc === -1 || idxAmount === -1) {
      res.status(400).json({
        error: 'Cabeçalhos obrigatórios não encontrados. Inclua ao menos: data, descricao, valor_brl (ou valor).',
      });
      return;
    }

    const userCategories = db
      .prepare('SELECT id, name, type FROM categories WHERE user_id = ?')
      .all(req.auth!.userId) as Array<{ id: string; name: string; type: string }>;

    let imported = 0;
    const errors: string[] = [];

    for (let i = 1; i < Math.min(lines.length, 501); i++) {
      const cols = parseCsvLine(lines[i], delimiter);
      const rawDate = cols[idxDate] || '';
      const rawDesc = cols[idxDesc] || '';
      const rawAmount = cols[idxAmount] || '';
      const rawType = idxType >= 0 ? (cols[idxType] || '').toUpperCase() : 'DESPESA';
      const rawCat = idxCat >= 0 ? (cols[idxCat] || '').toLowerCase() : '';

      let isoDate = rawDate;
      const brDate = rawDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      if (brDate) isoDate = `${brDate[3]}-${brDate[2]}-${brDate[1]}`;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
        errors.push(`Linha ${i + 1}: data inválida (${rawDate}).`);
        continue;
      }

      const amountCents = parseCurrencyToCents(rawAmount.replace(/^-/, ''));
      if (!amountCents || amountCents <= 0) {
        errors.push(`Linha ${i + 1}: valor inválido (${rawAmount}).`);
        continue;
      }

      const type = /RECEITA|INCOME|CREDITO/.test(rawType) ? 'INCOME' : 'EXPENSE';
      const matchedCat = rawCat
        ? userCategories.find((c) => c.type === type && c.name.toLowerCase().includes(rawCat))
        : undefined;

      createTransaction(db, {
        userId: req.auth!.userId,
        type,
        amountCents,
        description: rawDesc.slice(0, 160) || 'Importação CSV',
        occurredOn: isoDate,
        categoryId: matchedCat?.id ?? null,
        paymentMethod: 'OTHER',
        origin: 'IMPORT',
        status: 'CONFIRMED',
      });
      imported++;
    }

    res.status(201).json({ imported, errors: errors.slice(0, 20) });
  });

  // Recurring rules
  router.get('/recurring', (req, res) => {
    const rows = db
      .prepare(
        `SELECT r.*, c.name AS category_name, a.name AS account_name
         FROM recurring_rules r
         LEFT JOIN categories c ON c.id = r.category_id AND c.user_id = r.user_id
         LEFT JOIN accounts a ON a.id = r.account_id AND a.user_id = r.user_id
         WHERE r.user_id = ?
         ORDER BY r.next_due_date ASC`
      )
      .all(req.auth!.userId) as Array<Record<string, unknown>>;
    res.json({ rules: rows.map(mapRecurringRow) });
  });

  router.post('/recurring', (req, res) => {
    const parsed = recurringSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
      return;
    }
    const id = randomId();
    const d = parsed.data;
    db.prepare(
      `INSERT INTO recurring_rules (
        id, user_id, type, amount_cents, description, category_id, account_id,
        payment_method, frequency, day_of_month, start_date, end_date, next_due_date, active, is_demo, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?)`
    ).run(
      id,
      req.auth!.userId,
      d.type,
      d.amountCents,
      d.description,
      d.categoryId ?? null,
      d.accountId ?? null,
      d.paymentMethod,
      d.frequency,
      d.dayOfMonth,
      d.startDate,
      d.endDate ?? null,
      d.startDate,
      new Date().toISOString()
    );
    materializeRecurringRulesForUser(db, req.auth!.userId, req.auth!.timezone);
    res.status(201).json({ id });
  });

  router.delete('/recurring/:id', (req, res) => {
    const result = db
      .prepare('DELETE FROM recurring_rules WHERE id = ? AND user_id = ?')
      .run(req.params.id, req.auth!.userId);
    if (!result.changes) {
      res.status(404).json({ error: 'Regra recorrente não encontrada.' });
      return;
    }
    res.json({ ok: true });
  });

  // Budgets
  router.get('/budgets', (req, res) => {
    const month = typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : null;
    const rows = db
      .prepare(
        `SELECT b.*, c.name AS category_name, c.color AS category_color,
          COALESCE((
            SELECT SUM(t.amount_cents)
            FROM transactions t
            WHERE t.user_id = b.user_id AND t.category_id = b.category_id
              AND t.type = 'EXPENSE' AND t.status = 'CONFIRMED'
              AND substr(t.occurred_on, 1, 7) = b.month
          ), 0) AS spent_cents
         FROM budgets b
         JOIN categories c ON c.id = b.category_id AND c.user_id = b.user_id
         WHERE b.user_id = ? ${month ? 'AND b.month = ?' : ''}
         ORDER BY b.month DESC, c.name ASC`
      )
      .all(...(month ? [req.auth!.userId, month] : [req.auth!.userId])) as Array<Record<string, unknown>>;
    res.json({ budgets: rows.map(mapBudgetRow) });
  });

  router.post('/budgets', (req, res) => {
    const parsed = budgetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
      return;
    }
    const d = parsed.data;
    const cat = db
      .prepare('SELECT id FROM categories WHERE id = ? AND user_id = ?')
      .get(d.categoryId, req.auth!.userId);
    if (!cat) {
      res.status(400).json({ error: 'Categoria não encontrada.' });
      return;
    }
    const existing = db
      .prepare('SELECT id FROM budgets WHERE user_id = ? AND category_id = ? AND month = ?')
      .get(req.auth!.userId, d.categoryId, d.month) as { id: string } | undefined;

    if (existing) {
      db.prepare('UPDATE budgets SET limit_cents = ?, alert_threshold_pct = ? WHERE id = ? AND user_id = ?').run(
        d.limitCents,
        d.alertThresholdPct,
        existing.id,
        req.auth!.userId
      );
      res.json({ id: existing.id });
      return;
    }

    const id = randomId();
    db.prepare(
      `INSERT INTO budgets (id, user_id, category_id, month, limit_cents, alert_threshold_pct, is_demo, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
    ).run(id, req.auth!.userId, d.categoryId, d.month, d.limitCents, d.alertThresholdPct, new Date().toISOString());
    res.status(201).json({ id });
  });

  router.delete('/budgets/:id', (req, res) => {
    const result = db.prepare('DELETE FROM budgets WHERE id = ? AND user_id = ?').run(req.params.id, req.auth!.userId);
    if (!result.changes) {
      res.status(404).json({ error: 'Orçamento não encontrado.' });
      return;
    }
    res.json({ ok: true });
  });

  // Savings Goals
  router.get('/goals', (req, res) => {
    const rows = db
      .prepare('SELECT * FROM savings_goals WHERE user_id = ? ORDER BY created_at DESC')
      .all(req.auth!.userId) as Array<Record<string, unknown>>;
    res.json({
      goals: rows.map((r) => ({
        id: String(r.id),
        userId: String(r.user_id),
        name: String(r.name),
        targetCents: Number(r.target_cents),
        currentCents: Number(r.current_cents),
        targetDate: r.target_date ? String(r.target_date) : null,
        isDemo: Boolean(r.is_demo),
        createdAt: String(r.created_at),
      })),
    });
  });

  router.post('/goals', (req, res) => {
    const parsed = goalSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
      return;
    }
    const id = randomId();
    const now = new Date().toISOString();
    const d = parsed.data;
    db.prepare(
      `INSERT INTO savings_goals (id, user_id, name, target_cents, current_cents, target_date, is_demo, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).run(id, req.auth!.userId, d.name, d.targetCents, d.currentCents, d.targetDate ?? null, now, now);
    res.status(201).json({ id });
  });

  router.patch('/goals/:id', (req, res) => {
    const parsed = goalSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Dados inválidos.' });
      return;
    }
    const existing = db
      .prepare('SELECT * FROM savings_goals WHERE id = ? AND user_id = ?')
      .get(req.params.id, req.auth!.userId) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Meta não encontrada.' });
      return;
    }
    db.prepare(
      'UPDATE savings_goals SET name = ?, target_cents = ?, current_cents = ?, target_date = ?, updated_at = ? WHERE id = ? AND user_id = ?'
    ).run(
      parsed.data.name ?? String(existing.name),
      parsed.data.targetCents ?? Number(existing.target_cents),
      parsed.data.currentCents ?? Number(existing.current_cents),
      parsed.data.targetDate !== undefined ? parsed.data.targetDate : existing.target_date ? String(existing.target_date) : null,
      new Date().toISOString(),
      req.params.id,
      req.auth!.userId
    );
    res.json({ ok: true });
  });

  router.delete('/goals/:id', (req, res) => {
    const result = db
      .prepare('DELETE FROM savings_goals WHERE id = ? AND user_id = ?')
      .run(req.params.id, req.auth!.userId);
    if (!result.changes) {
      res.status(404).json({ error: 'Meta não encontrada.' });
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
