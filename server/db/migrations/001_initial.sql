-- Conta Clara - Migração Inicial (v001)
-- Todos os valores monetários são armazenados em centavos inteiros (INTEGER).

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
  auto_confirm_low_risk INTEGER NOT NULL DEFAULT 0,
  low_risk_limit_cents INTEGER NOT NULL DEFAULT 50000,
  message_retention_days INTEGER NOT NULL DEFAULT 90,
  hide_balances_by_default INTEGER NOT NULL DEFAULT 0,
  onboarding_completed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  user_agent TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('CHECKING', 'SAVINGS', 'CREDIT_CARD', 'WALLET', 'INVESTMENT')),
  institution TEXT,
  initial_balance_cents INTEGER NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '#0F766E',
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_accounts_user_id ON accounts(user_id);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('INCOME', 'EXPENSE')),
  color TEXT NOT NULL DEFAULT '#0F766E',
  icon TEXT NOT NULL DEFAULT 'tag',
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, name, type)
);
CREATE INDEX IF NOT EXISTS idx_categories_user_id ON categories(user_id);

CREATE TABLE IF NOT EXISTS recurring_rules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('INCOME', 'EXPENSE')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  description TEXT NOT NULL,
  category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  payment_method TEXT NOT NULL DEFAULT 'OTHER',
  frequency TEXT NOT NULL CHECK (frequency IN ('WEEKLY', 'MONTHLY', 'YEARLY')),
  day_of_month INTEGER NOT NULL DEFAULT 1,
  start_date TEXT NOT NULL,
  end_date TEXT,
  next_due_date TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recurring_rules_user_id ON recurring_rules(user_id);

CREATE TABLE IF NOT EXISTS whatsapp_links (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  phone_e164 TEXT UNIQUE,
  phone_hash TEXT,
  verified INTEGER NOT NULL DEFAULT 0,
  verification_code_hash TEXT,
  verification_expires_at TEXT,
  last_message_at TEXT,
  last_message_direction TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inbound_messages (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  external_event_id TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  sender_phone_hash TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'INBOUND',
  message_text TEXT,
  parsed_json TEXT,
  processing_status TEXT NOT NULL DEFAULT 'RECEIVED',
  reply_text TEXT,
  received_at TEXT NOT NULL,
  expires_at TEXT,
  UNIQUE(provider, external_event_id)
);
CREATE INDEX IF NOT EXISTS idx_inbound_messages_user_id ON inbound_messages(user_id, received_at DESC);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('INCOME', 'EXPENSE')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL DEFAULT 'BRL',
  description TEXT NOT NULL,
  original_text TEXT,
  occurred_on TEXT NOT NULL,
  category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  payment_method TEXT NOT NULL DEFAULT 'OTHER',
  origin TEXT NOT NULL CHECK (origin IN ('APP', 'WHATSAPP', 'IMPORT')),
  status TEXT NOT NULL CHECK (status IN ('CONFIRMED', 'PENDING', 'REJECTED', 'REVERSED')),
  confidence REAL,
  installment_group_id TEXT,
  installment_number INTEGER,
  installment_total INTEGER,
  recurring_rule_id TEXT REFERENCES recurring_rules(id) ON DELETE SET NULL,
  recurring_occurrence_key TEXT,
  inbound_message_id TEXT REFERENCES inbound_messages(id) ON DELETE SET NULL,
  idempotency_key TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, recurring_occurrence_key),
  UNIQUE(user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_transactions_user_date ON transactions(user_id, occurred_on DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_user_status ON transactions(user_id, status);

CREATE TABLE IF NOT EXISTS pending_confirmations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  transaction_id TEXT REFERENCES transactions(id) ON DELETE CASCADE,
  inbound_message_id TEXT REFERENCES inbound_messages(id) ON DELETE SET NULL,
  question_type TEXT NOT NULL, -- 'CONFIRM_ALL' | 'CLARIFY_CATEGORY' | 'CLARIFY_ACCOUNT' | 'CLARIFY_AMOUNT'
  question_text TEXT NOT NULL,
  options_json TEXT,
  draft_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED', 'CANCELLED', 'EXPIRED')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pending_confirmations_user_open ON pending_confirmations(user_id, status);

CREATE TABLE IF NOT EXISTS transaction_history (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  changed_fields_json TEXT NOT NULL,
  previous_snapshot_json TEXT,
  new_snapshot_json TEXT,
  source TEXT NOT NULL CHECK (source IN ('APP', 'WHATSAPP', 'IMPORT')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tx_history_tx_id ON transaction_history(transaction_id, created_at DESC);

CREATE TABLE IF NOT EXISTS budgets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  month TEXT NOT NULL, -- YYYY-MM
  limit_cents INTEGER NOT NULL CHECK (limit_cents > 0),
  alert_threshold_pct INTEGER NOT NULL DEFAULT 80,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, category_id, month)
);

CREATE TABLE IF NOT EXISTS savings_goals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  target_cents INTEGER NOT NULL CHECK (target_cents > 0),
  current_cents INTEGER NOT NULL DEFAULT 0 CHECK (current_cents >= 0),
  target_date TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  metadata_json TEXT,
  ip_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_id ON audit_logs(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS gateway_health_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);
