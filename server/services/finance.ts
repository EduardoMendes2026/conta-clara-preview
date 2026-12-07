import type { AppDatabase } from '../db/database.js';
import { writeAuditLog } from '../db/database.js';
import { randomId } from '../security/crypto.js';
import { formatMonthLabel, getCurrentMonthInTimezone, getTodayInTimezone, shiftMonth } from '../../shared/format.js';
import type {
  Account,
  Budget,
  DashboardSummary,
  PaymentMethod,
  RecurrenceFrequency,
  RecurringRule,
  Transaction,
  TransactionOrigin,
  TransactionStatus,
  TransactionType,
} from '../../shared/types.js';

export interface CreateTransactionInput {
  userId: string;
  type: TransactionType;
  amountCents: number;
  description: string;
  originalText?: string | null;
  occurredOn: string;
  categoryId?: string | null;
  accountId?: string | null;
  paymentMethod?: PaymentMethod;
  origin: TransactionOrigin;
  status?: TransactionStatus;
  confidence?: number | null;
  installments?: number;
  recurringRuleId?: string | null;
  recurringOccurrenceKey?: string | null;
  inboundMessageId?: string | null;
  idempotencyKey?: string | null;
  isDemo?: boolean;
}

function mapTransactionRow(row: Record<string, unknown>): Transaction {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    type: row.type as TransactionType,
    amountCents: Number(row.amount_cents),
    currency: String(row.currency || 'BRL'),
    description: String(row.description),
    originalText: row.original_text ? String(row.original_text) : null,
    occurredOn: String(row.occurred_on),
    categoryId: row.category_id ? String(row.category_id) : null,
    categoryName: row.category_name ? String(row.category_name) : null,
    categoryColor: row.category_color ? String(row.category_color) : null,
    accountId: row.account_id ? String(row.account_id) : null,
    accountName: row.account_name ? String(row.account_name) : null,
    paymentMethod: (row.payment_method || 'OTHER') as PaymentMethod,
    origin: row.origin as TransactionOrigin,
    status: row.status as TransactionStatus,
    confidence: row.confidence !== null && row.confidence !== undefined ? Number(row.confidence) : null,
    installmentGroupId: row.installment_group_id ? String(row.installment_group_id) : null,
    installmentNumber: row.installment_number ? Number(row.installment_number) : null,
    installmentTotal: row.installment_total ? Number(row.installment_total) : null,
    recurringRuleId: row.recurring_rule_id ? String(row.recurring_rule_id) : null,
    inboundMessageId: row.inbound_message_id ? String(row.inbound_message_id) : null,
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function getTransactionById(db: AppDatabase, userId: string, txId: string): Transaction | null {
  const row = db
    .prepare(
      `
    SELECT t.*, c.name AS category_name, c.color AS category_color, a.name AS account_name
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id AND c.user_id = t.user_id
    LEFT JOIN accounts a ON a.id = t.account_id AND a.user_id = t.user_id
    WHERE t.id = ? AND t.user_id = ?
  `
    )
    .get(txId, userId) as Record<string, unknown> | undefined;

  return row ? mapTransactionRow(row) : null;
}

export function recordTransactionHistory(
  db: AppDatabase,
  params: {
    userId: string;
    transactionId: string;
    action: string;
    changedFields: Record<string, unknown>;
    previousSnapshot: Record<string, unknown> | null;
    newSnapshot: Record<string, unknown> | null;
    source: TransactionOrigin;
  }
) {
  db.prepare(
    `
    INSERT INTO transaction_history (
      id, user_id, transaction_id, action, changed_fields_json,
      previous_snapshot_json, new_snapshot_json, source, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `
  ).run(
    randomId(),
    params.userId,
    params.transactionId,
    params.action,
    JSON.stringify(params.changedFields),
    params.previousSnapshot ? JSON.stringify(params.previousSnapshot) : null,
    params.newSnapshot ? JSON.stringify(params.newSnapshot) : null,
    params.source,
    new Date().toISOString()
  );
}

function addMonthsToDate(isoDate: string, months: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, lastDay);
  const finalDate = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), clampedDay));
  return finalDate.toISOString().slice(0, 10);
}

export function createTransaction(db: AppDatabase, input: CreateTransactionInput): Transaction[] {
  // Idempotency check
  if (input.idempotencyKey) {
    const existing = db
      .prepare('SELECT id FROM transactions WHERE user_id = ? AND idempotency_key = ?')
      .get(input.userId, input.idempotencyKey) as { id: string } | undefined;
    if (existing) {
      const tx = getTransactionById(db, input.userId, existing.id);
      return tx ? [tx] : [];
    }
  }

  // Validate ownership of category & account
  if (input.categoryId) {
    const cat = db
      .prepare('SELECT id FROM categories WHERE id = ? AND user_id = ?')
      .get(input.categoryId, input.userId);
    if (!cat) throw new Error('Categoria não encontrada para este usuário.');
  }
  if (input.accountId) {
    const acc = db
      .prepare('SELECT id FROM accounts WHERE id = ? AND user_id = ?')
      .get(input.accountId, input.userId);
    if (!acc) throw new Error('Conta não encontrada para este usuário.');
  }

  const totalInstallments = Math.max(1, Math.min(48, input.installments ?? 1));
  const groupId = totalInstallments > 1 ? randomId() : null;
  const basePerInstallment = Math.floor(input.amountCents / totalInstallments);
  const remainder = input.amountCents - basePerInstallment * totalInstallments;
  const now = new Date().toISOString();
  const createdIds: string[] = [];

  db.exec('BEGIN;');
  try {
    for (let i = 0; i < totalInstallments; i++) {
      const txId = randomId();
      const amount = i === 0 ? basePerInstallment + remainder : basePerInstallment;
      const occurredOn = i === 0 ? input.occurredOn : addMonthsToDate(input.occurredOn, i);
      const description =
        totalInstallments > 1 ? `${input.description} (${i + 1}/${totalInstallments})` : input.description;
      const idemKey = input.idempotencyKey
        ? totalInstallments > 1
          ? `${input.idempotencyKey}:p${i + 1}`
          : input.idempotencyKey
        : null;

      db.prepare(
        `
        INSERT INTO transactions (
          id, user_id, type, amount_cents, currency, description, original_text,
          occurred_on, category_id, account_id, payment_method, origin, status,
          confidence, installment_group_id, installment_number, installment_total,
          recurring_rule_id, recurring_occurrence_key, inbound_message_id,
          idempotency_key, is_demo, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'BRL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
      ).run(
        txId,
        input.userId,
        input.type,
        amount,
        description,
        input.originalText ?? null,
        occurredOn,
        input.categoryId ?? null,
        input.accountId ?? null,
        input.paymentMethod ?? 'OTHER',
        input.origin,
        input.status ?? 'CONFIRMED',
        input.confidence ?? null,
        groupId,
        totalInstallments > 1 ? i + 1 : null,
        totalInstallments > 1 ? totalInstallments : null,
        input.recurringRuleId ?? null,
        input.recurringOccurrenceKey ?? null,
        input.inboundMessageId ?? null,
        idemKey,
        input.isDemo ? 1 : 0,
        now,
        now
      );

      recordTransactionHistory(db, {
        userId: input.userId,
        transactionId: txId,
        action: 'CREATED',
        changedFields: { amountCents: amount, status: input.status ?? 'CONFIRMED', occurredOn },
        previousSnapshot: null,
        newSnapshot: {
          type: input.type,
          amountCents: amount,
          description,
          occurredOn,
          categoryId: input.categoryId ?? null,
          accountId: input.accountId ?? null,
          paymentMethod: input.paymentMethod ?? 'OTHER',
          status: input.status ?? 'CONFIRMED',
        },
        source: input.origin,
      });

      createdIds.push(txId);
    }

    writeAuditLog(db, {
      userId: input.userId,
      action: 'TRANSACTION_CREATED',
      entityType: 'transaction',
      entityId: createdIds[0],
      metadata: { origin: input.origin, installments: totalInstallments, status: input.status ?? 'CONFIRMED' },
    });

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return createdIds
    .map((id) => getTransactionById(db, input.userId, id))
    .filter((t): t is Transaction => Boolean(t));
}

export function updateTransaction(
  db: AppDatabase,
  userId: string,
  txId: string,
  updates: Partial<{
    type: TransactionType;
    amountCents: number;
    description: string;
    occurredOn: string;
    categoryId: string | null;
    accountId: string | null;
    paymentMethod: PaymentMethod;
    status: TransactionStatus;
  }>,
  source: TransactionOrigin = 'APP'
): Transaction | null {
  const existing = getTransactionById(db, userId, txId);
  if (!existing) return null;

  if (updates.categoryId) {
    const cat = db.prepare('SELECT id FROM categories WHERE id = ? AND user_id = ?').get(updates.categoryId, userId);
    if (!cat) throw new Error('Categoria inválida para este usuário.');
  }
  if (updates.accountId) {
    const acc = db.prepare('SELECT id FROM accounts WHERE id = ? AND user_id = ?').get(updates.accountId, userId);
    if (!acc) throw new Error('Conta inválida para este usuário.');
  }

  const next = {
    type: updates.type ?? existing.type,
    amountCents: updates.amountCents ?? existing.amountCents,
    description: updates.description ?? existing.description,
    occurredOn: updates.occurredOn ?? existing.occurredOn,
    categoryId: updates.categoryId !== undefined ? updates.categoryId : existing.categoryId,
    accountId: updates.accountId !== undefined ? updates.accountId : existing.accountId,
    paymentMethod: updates.paymentMethod ?? existing.paymentMethod,
    status: updates.status ?? existing.status,
  };

  const now = new Date().toISOString();
  db.prepare(
    `
    UPDATE transactions
    SET type = ?, amount_cents = ?, description = ?, occurred_on = ?,
        category_id = ?, account_id = ?, payment_method = ?, status = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `
  ).run(
    next.type,
    next.amountCents,
    next.description,
    next.occurredOn,
    next.categoryId,
    next.accountId,
    next.paymentMethod,
    next.status,
    now,
    txId,
    userId
  );

  recordTransactionHistory(db, {
    userId,
    transactionId: txId,
    action: updates.status === 'REVERSED' ? 'REVERSED' : updates.status === 'CONFIRMED' && existing.status === 'PENDING' ? 'CONFIRMED' : 'UPDATED',
    changedFields: updates,
    previousSnapshot: {
      type: existing.type,
      amountCents: existing.amountCents,
      description: existing.description,
      occurredOn: existing.occurredOn,
      categoryId: existing.categoryId,
      accountId: existing.accountId,
      paymentMethod: existing.paymentMethod,
      status: existing.status,
    },
    newSnapshot: next,
    source,
  });

  writeAuditLog(db, {
    userId,
    action: 'TRANSACTION_UPDATED',
    entityType: 'transaction',
    entityId: txId,
    metadata: { source, fields: Object.keys(updates) },
  });

  return getTransactionById(db, userId, txId);
}

export function undoLastTransactionChange(
  db: AppDatabase,
  userId: string,
  txId: string,
  source: TransactionOrigin = 'APP'
): Transaction | null {
  const existing = getTransactionById(db, userId, txId);
  if (!existing) return null;

  const latestHistory = db
    .prepare(
      `
    SELECT * FROM transaction_history
    WHERE transaction_id = ? AND user_id = ?
    ORDER BY created_at DESC
    LIMIT 1
  `
    )
    .get(txId, userId) as Record<string, unknown> | undefined;

  if (!latestHistory || !latestHistory.previous_snapshot_json) {
    // If created only, mark as REVERSED
    return updateTransaction(db, userId, txId, { status: 'REVERSED' }, source);
  }

  const prev = JSON.parse(String(latestHistory.previous_snapshot_json)) as {
    type: TransactionType;
    amountCents: number;
    description: string;
    occurredOn: string;
    categoryId: string | null;
    accountId: string | null;
    paymentMethod: PaymentMethod;
    status: TransactionStatus;
  };

  return updateTransaction(db, userId, txId, prev, source);
}

export function materializeRecurringRulesForUser(db: AppDatabase, userId: string, timezone: string): number {
  const today = getTodayInTimezone(timezone);
  const rules = db
    .prepare('SELECT * FROM recurring_rules WHERE user_id = ? AND active = 1 AND next_due_date <= ?')
    .all(userId, today) as Array<Record<string, unknown>>;

  let generated = 0;

  for (const rule of rules) {
    let nextDue = String(rule.next_due_date);
    const endDate = rule.end_date ? String(rule.end_date) : null;
    const freq = rule.frequency as RecurrenceFrequency;
    let safetyCounter = 0;

    while (nextDue <= today && (!endDate || nextDue <= endDate) && safetyCounter < 24) {
      safetyCounter++;
      const occurrenceKey = `${rule.id}:${nextDue}`;
      const exists = db
        .prepare('SELECT id FROM transactions WHERE user_id = ? AND recurring_occurrence_key = ?')
        .get(userId, occurrenceKey);

      if (!exists) {
        createTransaction(db, {
          userId,
          type: rule.type as TransactionType,
          amountCents: Number(rule.amount_cents),
          description: String(rule.description),
          occurredOn: nextDue,
          categoryId: rule.category_id ? String(rule.category_id) : null,
          accountId: rule.account_id ? String(rule.account_id) : null,
          paymentMethod: (rule.payment_method || 'OTHER') as PaymentMethod,
          origin: 'APP',
          status: 'CONFIRMED',
          recurringRuleId: String(rule.id),
          recurringOccurrenceKey: occurrenceKey,
          isDemo: Boolean(rule.is_demo),
        });
        generated++;
      }

      if (freq === 'WEEKLY') {
        const [y, m, d] = nextDue.split('-').map(Number);
        nextDue = new Date(Date.UTC(y, m - 1, d + 7)).toISOString().slice(0, 10);
      } else if (freq === 'YEARLY') {
        nextDue = addMonthsToDate(nextDue, 12);
      } else {
        nextDue = addMonthsToDate(nextDue, 1);
      }
    }

    db.prepare('UPDATE recurring_rules SET next_due_date = ? WHERE id = ? AND user_id = ?').run(
      nextDue,
      String(rule.id),
      userId
    );
  }

  return generated;
}

export function getAccountsWithBalances(db: AppDatabase, userId: string): Array<Account & { currentBalanceCents: number }> {
  const rows = db
    .prepare(
      `
    SELECT a.*,
      COALESCE(SUM(CASE WHEN t.status = 'CONFIRMED' AND t.type = 'INCOME' THEN t.amount_cents ELSE 0 END), 0) AS income_sum,
      COALESCE(SUM(CASE WHEN t.status = 'CONFIRMED' AND t.type = 'EXPENSE' THEN t.amount_cents ELSE 0 END), 0) AS expense_sum
    FROM accounts a
    LEFT JOIN transactions t ON t.account_id = a.id AND t.user_id = a.user_id
    WHERE a.user_id = ?
    GROUP BY a.id
    ORDER BY a.created_at ASC
  `
    )
    .all(userId) as Array<Record<string, unknown>>;

  return rows.map((r) => {
    const initial = Number(r.initial_balance_cents);
    const income = Number(r.income_sum);
    const expense = Number(r.expense_sum);
    return {
      id: String(r.id),
      userId: String(r.user_id),
      name: String(r.name),
      type: r.type as Account['type'],
      institution: r.institution ? String(r.institution) : null,
      initialBalanceCents: initial,
      currentBalanceCents: initial + income - expense,
      color: String(r.color || '#0F766E'),
      isDemo: Boolean(r.is_demo),
      createdAt: String(r.created_at),
    };
  });
}

export function getDashboardSummary(
  db: AppDatabase,
  userId: string,
  timezone: string,
  requestedMonth?: string
): DashboardSummary {
  materializeRecurringRulesForUser(db, userId, timezone);

  const month = requestedMonth && /^\d{4}-\d{2}$/.test(requestedMonth) ? requestedMonth : getCurrentMonthInTimezone(timezone);
  const previousMonth = shiftMonth(month, -1);

  const monthTotals = (ym: string) => {
    const row = db
      .prepare(
        `
      SELECT
        COALESCE(SUM(CASE WHEN type = 'INCOME' THEN amount_cents ELSE 0 END), 0) AS income_cents,
        COALESCE(SUM(CASE WHEN type = 'EXPENSE' THEN amount_cents ELSE 0 END), 0) AS expense_cents
      FROM transactions
      WHERE user_id = ? AND status = 'CONFIRMED' AND substr(occurred_on, 1, 7) = ?
    `
      )
      .get(userId, ym) as { income_cents: number; expense_cents: number };
    return {
      incomeCents: Number(row.income_cents || 0),
      expenseCents: Number(row.expense_cents || 0),
    };
  };

  const curr = monthTotals(month);
  const prev = monthTotals(previousMonth);
  const accounts = getAccountsWithBalances(db, userId);
  const totalAccountBalanceCents = accounts.reduce((acc, a) => acc + a.currentBalanceCents, 0);

  const catRows = db
    .prepare(
      `
    SELECT t.category_id, COALESCE(c.name, 'Sem categoria') AS category_name,
           COALESCE(c.color, '#64748B') AS color,
           SUM(t.amount_cents) AS total_cents
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id AND c.user_id = t.user_id
    WHERE t.user_id = ? AND t.status = 'CONFIRMED' AND t.type = 'EXPENSE' AND substr(t.occurred_on, 1, 7) = ?
    GROUP BY t.category_id, category_name, color
    ORDER BY total_cents DESC
  `
    )
    .all(userId, month) as Array<Record<string, unknown>>;

  const totalCatExpense = catRows.reduce((s, r) => s + Number(r.total_cents), 0);
  const byCategory = catRows.map((r) => ({
    categoryId: r.category_id ? String(r.category_id) : null,
    categoryName: String(r.category_name),
    color: String(r.color),
    totalCents: Number(r.total_cents),
    percentage: totalCatExpense > 0 ? Math.round((Number(r.total_cents) / totalCatExpense) * 100) : 0,
  }));

  const monthlySeries = [];
  for (let i = 5; i >= 0; i--) {
    const m = shiftMonth(month, -i);
    const t = monthTotals(m);
    monthlySeries.push({
      month: m,
      label: formatMonthLabel(m),
      incomeCents: t.incomeCents,
      expenseCents: t.expenseCents,
      netCents: t.incomeCents - t.expenseCents,
    });
  }

  const recentRows = db
    .prepare(
      `
    SELECT t.*, c.name AS category_name, c.color AS category_color, a.name AS account_name
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id AND c.user_id = t.user_id
    LEFT JOIN accounts a ON a.id = t.account_id AND a.user_id = t.user_id
    WHERE t.user_id = ? AND t.status != 'REJECTED'
    ORDER BY t.occurred_on DESC, t.created_at DESC
    LIMIT 8
  `
    )
    .all(userId) as Array<Record<string, unknown>>;

  const pendingRows = db
    .prepare(
      `
    SELECT t.*, c.name AS category_name, c.color AS category_color, a.name AS account_name
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id AND c.user_id = t.user_id
    LEFT JOIN accounts a ON a.id = t.account_id AND a.user_id = t.user_id
    WHERE t.user_id = ? AND t.status = 'PENDING'
    ORDER BY t.created_at DESC
    LIMIT 20
  `
    )
    .all(userId) as Array<Record<string, unknown>>;

  const budgetRows = db
    .prepare(
      `
    SELECT b.*, c.name AS category_name,
      COALESCE((
        SELECT SUM(t.amount_cents)
        FROM transactions t
        WHERE t.user_id = b.user_id AND t.category_id = b.category_id
          AND t.type = 'EXPENSE' AND t.status = 'CONFIRMED'
          AND substr(t.occurred_on, 1, 7) = b.month
      ), 0) AS spent_cents
    FROM budgets b
    JOIN categories c ON c.id = b.category_id
    WHERE b.user_id = ? AND b.month = ?
  `
    )
    .all(userId, month) as Array<Record<string, unknown>>;

  const budgetAlerts = budgetRows
    .map((b) => {
      const limitCents = Number(b.limit_cents);
      const spentCents = Number(b.spent_cents);
      const percent = limitCents > 0 ? Math.round((spentCents / limitCents) * 100) : 0;
      const threshold = Number(b.alert_threshold_pct || 80);
      if (percent < threshold) return null;
      return {
        budgetId: String(b.id),
        categoryName: String(b.category_name),
        spentCents,
        limitCents,
        percent,
        level: percent >= 100 ? ('EXCEEDED' as const) : ('WARNING' as const),
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  const demoCheck = db
    .prepare('SELECT 1 FROM transactions WHERE user_id = ? AND is_demo = 1 LIMIT 1')
    .get(userId);

  return {
    month,
    previousMonth,
    incomeCents: curr.incomeCents,
    expenseCents: curr.expenseCents,
    netCents: curr.incomeCents - curr.expenseCents,
    previousIncomeCents: prev.incomeCents,
    previousExpenseCents: prev.expenseCents,
    previousNetCents: prev.incomeCents - prev.expenseCents,
    totalAccountBalanceCents,
    pendingCount: pendingRows.length,
    accounts,
    byCategory,
    monthlySeries,
    recentTransactions: recentRows.map(mapTransactionRow),
    pendingTransactions: pendingRows.map(mapTransactionRow),
    budgetAlerts,
    hasDemoData: Boolean(demoCheck),
  };
}

export function seedDemoDataForUser(db: AppDatabase, userId: string, timezone: string): void {
  const existingDemo = db
    .prepare('SELECT 1 FROM accounts WHERE user_id = ? AND is_demo = 1 LIMIT 1')
    .get(userId);
  if (existingDemo) return;

  const now = new Date().toISOString();
  const today = getTodayInTimezone(timezone);
  const currentMonth = today.slice(0, 7);
  const prevMonth = shiftMonth(currentMonth, -1);

  const getCatId = (name: string) => {
    const row = db
      .prepare('SELECT id FROM categories WHERE user_id = ? AND name = ? LIMIT 1')
      .get(userId, name) as { id: string } | undefined;
    return row?.id ?? null;
  };

  const accNubank = randomId();
  const accItau = randomId();
  const accCarteira = randomId();

  db.prepare(
    `INSERT INTO accounts (id, user_id, name, type, institution, initial_balance_cents, color, is_demo, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(accNubank, userId, 'Nubank (Demo)', 'CREDIT_CARD', 'Nubank', 0, '#820AD1', now, now);

  db.prepare(
    `INSERT INTO accounts (id, user_id, name, type, institution, initial_balance_cents, color, is_demo, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(accItau, userId, 'Conta Principal (Demo)', 'CHECKING', 'Banco Exemplo', 245000, '#0F766E', now, now);

  db.prepare(
    `INSERT INTO accounts (id, user_id, name, type, institution, initial_balance_cents, color, is_demo, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(accCarteira, userId, 'Carteira (Demo)', 'WALLET', null, 18000, '#EA580C', now, now);

  const demoTxs: Array<Omit<CreateTransactionInput, 'userId' | 'isDemo'>> = [
    {
      type: 'INCOME',
      amountCents: 480000,
      description: 'Salário mensal (Demo)',
      occurredOn: `${currentMonth}-05`,
      categoryId: getCatId('Salário'),
      accountId: accItau,
      paymentMethod: 'TRANSFER',
      origin: 'APP',
      status: 'CONFIRMED',
    },
    {
      type: 'EXPENSE',
      amountCents: 20000,
      description: 'Compras no mercado (Demo)',
      originalText: 'Gastei 200 reais no mercado hoje no cartão Nubank.',
      occurredOn: today,
      categoryId: getCatId('Mercado / Alimentação'),
      accountId: accNubank,
      paymentMethod: 'CREDIT_CARD',
      origin: 'WHATSAPP',
      status: 'CONFIRMED',
      confidence: 0.94,
    },
    {
      type: 'EXPENSE',
      amountCents: 8990,
      description: 'Internet fibra (Demo)',
      originalText: 'Paguei 89,90 de internet no Pix',
      occurredOn: `${currentMonth}-10`,
      categoryId: getCatId('Contas e Internet'),
      accountId: accItau,
      paymentMethod: 'PIX',
      origin: 'WHATSAPP',
      status: 'CONFIRMED',
      confidence: 0.92,
    },
    {
      type: 'EXPENSE',
      amountCents: 4200,
      description: 'Almoço executivo (Demo)',
      originalText: 'Ontem gastei 42 no almoço',
      occurredOn: today,
      categoryId: getCatId('Restaurante'),
      accountId: accNubank,
      paymentMethod: 'CARD',
      origin: 'WHATSAPP',
      status: 'PENDING',
      confidence: 0.72,
    },
    {
      type: 'EXPENSE',
      amountCents: 18000,
      description: 'Abastecimento posto (Demo)',
      originalText: 'Abasteci 180 no crédito',
      occurredOn: `${currentMonth}-08`,
      categoryId: getCatId('Transporte'),
      accountId: accNubank,
      paymentMethod: 'CREDIT_CARD',
      origin: 'WHATSAPP',
      status: 'CONFIRMED',
      confidence: 0.91,
    },
    {
      type: 'EXPENSE',
      amountCents: 125000,
      description: 'Aluguel e condomínio (Demo)',
      occurredOn: `${currentMonth}-06`,
      categoryId: getCatId('Moradia'),
      accountId: accItau,
      paymentMethod: 'BOLETO',
      origin: 'APP',
      status: 'CONFIRMED',
    },
    {
      type: 'INCOME',
      amountCents: 460000,
      description: 'Salário mês anterior (Demo)',
      occurredOn: `${prevMonth}-05`,
      categoryId: getCatId('Salário'),
      accountId: accItau,
      paymentMethod: 'TRANSFER',
      origin: 'APP',
      status: 'CONFIRMED',
    },
    {
      type: 'EXPENSE',
      amountCents: 198000,
      description: 'Despesas gerais mês anterior (Demo)',
      occurredOn: `${prevMonth}-14`,
      categoryId: getCatId('Mercado / Alimentação'),
      accountId: accItau,
      paymentMethod: 'PIX',
      origin: 'APP',
      status: 'CONFIRMED',
    },
  ];

  for (const item of demoTxs) {
    createTransaction(db, { ...item, userId, isDemo: true });
  }

  const mercadoCat = getCatId('Mercado / Alimentação');
  const transpCat = getCatId('Transporte');
  if (mercadoCat) {
    db.prepare(
      `INSERT OR IGNORE INTO budgets (id, user_id, category_id, month, limit_cents, alert_threshold_pct, is_demo, created_at)
       VALUES (?, ?, ?, ?, ?, 80, 1, ?)`
    ).run(randomId(), userId, mercadoCat, currentMonth, 90000, now);
  }
  if (transpCat) {
    db.prepare(
      `INSERT OR IGNORE INTO budgets (id, user_id, category_id, month, limit_cents, alert_threshold_pct, is_demo, created_at)
       VALUES (?, ?, ?, ?, ?, 80, 1, ?)`
    ).run(randomId(), userId, transpCat, currentMonth, 40000, now);
  }

  db.prepare(
    `INSERT INTO savings_goals (id, user_id, name, target_cents, current_cents, target_date, is_demo, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(randomId(), userId, 'Reserva de emergência (Demo)', 1200000, 420000, `${currentMonth.slice(0, 4)}-12-31`, now, now);

  db.prepare(
    `INSERT INTO recurring_rules (id, user_id, type, amount_cents, description, category_id, account_id, payment_method, frequency, day_of_month, start_date, next_due_date, active, is_demo, created_at)
     VALUES (?, ?, 'EXPENSE', 8990, 'Internet fibra (Demo)', ?, ?, 'PIX', 'MONTHLY', 10, ?, ?, 1, 1, ?)`
  ).run(randomId(), userId, getCatId('Contas e Internet'), accItau, `${currentMonth}-10`, `${shiftMonth(currentMonth, 1)}-10`, now);
}

export function clearDemoDataForUser(db: AppDatabase, userId: string): void {
  db.exec('BEGIN;');
  try {
    db.prepare('DELETE FROM transactions WHERE user_id = ? AND is_demo = 1').run(userId);
    db.prepare('DELETE FROM budgets WHERE user_id = ? AND is_demo = 1').run(userId);
    db.prepare('DELETE FROM savings_goals WHERE user_id = ? AND is_demo = 1').run(userId);
    db.prepare('DELETE FROM recurring_rules WHERE user_id = ? AND is_demo = 1').run(userId);
    db.prepare('DELETE FROM accounts WHERE user_id = ? AND is_demo = 1').run(userId);
    writeAuditLog(db, { userId, action: 'DEMO_DATA_CLEARED', entityType: 'user', entityId: userId });
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function mapBudgetRow(row: Record<string, unknown>): Budget {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    categoryId: String(row.category_id),
    categoryName: row.category_name ? String(row.category_name) : undefined,
    categoryColor: row.category_color ? String(row.category_color) : undefined,
    month: String(row.month),
    limitCents: Number(row.limit_cents),
    spentCents: row.spent_cents !== undefined ? Number(row.spent_cents) : undefined,
    alertThresholdPct: Number(row.alert_threshold_pct ?? 80),
    isDemo: Boolean(row.is_demo),
  };
}

export function mapRecurringRow(row: Record<string, unknown>): RecurringRule {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    type: row.type as TransactionType,
    amountCents: Number(row.amount_cents),
    description: String(row.description),
    categoryId: row.category_id ? String(row.category_id) : null,
    categoryName: row.category_name ? String(row.category_name) : null,
    accountId: row.account_id ? String(row.account_id) : null,
    accountName: row.account_name ? String(row.account_name) : null,
    paymentMethod: (row.payment_method || 'OTHER') as PaymentMethod,
    frequency: row.frequency as RecurrenceFrequency,
    dayOfMonth: Number(row.day_of_month),
    startDate: String(row.start_date),
    endDate: row.end_date ? String(row.end_date) : null,
    nextDueDate: String(row.next_due_date),
    active: Boolean(row.active),
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
  };
}

export function listTransactions(
  db: AppDatabase,
  userId: string,
  filters: {
    search?: string;
    from?: string;
    to?: string;
    categoryId?: string;
    accountId?: string;
    paymentMethod?: string;
    origin?: string;
    status?: string;
    type?: string;
    limit?: number;
  }
): Transaction[] {
  const clauses = ['t.user_id = ?'];
  const params: Array<string | number> = [userId];

  if (filters.search) {
    clauses.push('(LOWER(t.description) LIKE ? OR LOWER(COALESCE(t.original_text, \'\')) LIKE ?)');
    const q = `%${filters.search.toLowerCase()}%`;
    params.push(q, q);
  }
  if (filters.from) {
    clauses.push('t.occurred_on >= ?');
    params.push(filters.from);
  }
  if (filters.to) {
    clauses.push('t.occurred_on <= ?');
    params.push(filters.to);
  }
  if (filters.categoryId) {
    clauses.push('t.category_id = ?');
    params.push(filters.categoryId);
  }
  if (filters.accountId) {
    clauses.push('t.account_id = ?');
    params.push(filters.accountId);
  }
  if (filters.paymentMethod) {
    clauses.push('t.payment_method = ?');
    params.push(filters.paymentMethod);
  }
  if (filters.origin) {
    clauses.push('t.origin = ?');
    params.push(filters.origin);
  }
  if (filters.status) {
    clauses.push('t.status = ?');
    params.push(filters.status);
  }
  if (filters.type) {
    clauses.push('t.type = ?');
    params.push(filters.type);
  }

  const limit = Math.max(1, Math.min(500, filters.limit ?? 200));
  params.push(limit);

  const rows = db
    .prepare(
      `
    SELECT t.*, c.name AS category_name, c.color AS category_color, a.name AS account_name
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id AND c.user_id = t.user_id
    LEFT JOIN accounts a ON a.id = t.account_id AND a.user_id = t.user_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY t.occurred_on DESC, t.created_at DESC
    LIMIT ?
  `
    )
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map(mapTransactionRow);
}
