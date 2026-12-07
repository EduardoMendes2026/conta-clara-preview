export type TransactionType = 'INCOME' | 'EXPENSE';
export type TransactionStatus = 'CONFIRMED' | 'PENDING' | 'REJECTED' | 'REVERSED';
export type TransactionOrigin = 'APP' | 'WHATSAPP' | 'IMPORT';
export type PaymentMethod = 'PIX' | 'CREDIT_CARD' | 'DEBIT_CARD' | 'CARD' | 'CASH' | 'BOLETO' | 'TRANSFER' | 'OTHER';
export type AccountType = 'CHECKING' | 'SAVINGS' | 'CREDIT_CARD' | 'WALLET' | 'INVESTMENT';
export type RecurrenceFrequency = 'WEEKLY' | 'MONTHLY' | 'YEARLY';

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  timezone: string;
  autoConfirmLowRisk: boolean;
  lowRiskLimitCents: number;
  messageRetentionDays: number;
  hideBalancesByDefault: boolean;
  onboardingCompleted: boolean;
  hasDemoData: boolean;
  createdAt: string;
}

export interface Account {
  id: string;
  userId: string;
  name: string;
  type: AccountType;
  institution: string | null;
  initialBalanceCents: number;
  currentBalanceCents?: number;
  color: string;
  isDemo: boolean;
  createdAt: string;
}

export interface Category {
  id: string;
  userId: string;
  name: string;
  type: TransactionType;
  color: string;
  icon: string;
  isSystem: boolean;
  createdAt: string;
}

export interface Transaction {
  id: string;
  userId: string;
  type: TransactionType;
  amountCents: number;
  currency: string;
  description: string;
  originalText: string | null;
  occurredOn: string; // YYYY-MM-DD in user's timezone
  categoryId: string | null;
  categoryName?: string | null;
  categoryColor?: string | null;
  accountId: string | null;
  accountName?: string | null;
  paymentMethod: PaymentMethod;
  origin: TransactionOrigin;
  status: TransactionStatus;
  confidence: number | null;
  installmentGroupId: string | null;
  installmentNumber: number | null;
  installmentTotal: number | null;
  recurringRuleId: string | null;
  inboundMessageId: string | null;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TransactionHistoryEntry {
  id: string;
  transactionId: string;
  action: string;
  changedFields: Record<string, unknown>;
  previousSnapshot: Record<string, unknown> | null;
  newSnapshot: Record<string, unknown> | null;
  source: TransactionOrigin;
  createdAt: string;
}

export interface RecurringRule {
  id: string;
  userId: string;
  type: TransactionType;
  amountCents: number;
  description: string;
  categoryId: string | null;
  categoryName?: string | null;
  accountId: string | null;
  accountName?: string | null;
  paymentMethod: PaymentMethod;
  frequency: RecurrenceFrequency;
  dayOfMonth: number;
  startDate: string;
  endDate: string | null;
  nextDueDate: string;
  active: boolean;
  isDemo: boolean;
  createdAt: string;
}

export interface Budget {
  id: string;
  userId: string;
  categoryId: string;
  categoryName?: string;
  categoryColor?: string;
  month: string; // YYYY-MM
  limitCents: number;
  spentCents?: number;
  alertThresholdPct: number;
  isDemo: boolean;
}

export interface SavingsGoal {
  id: string;
  userId: string;
  name: string;
  targetCents: number;
  currentCents: number;
  targetDate: string | null;
  isDemo: boolean;
  createdAt: string;
}

export interface DashboardSummary {
  month: string;
  previousMonth: string;
  incomeCents: number;
  expenseCents: number;
  netCents: number;
  previousIncomeCents: number;
  previousExpenseCents: number;
  previousNetCents: number;
  totalAccountBalanceCents: number;
  pendingCount: number;
  accounts: Array<Account & { currentBalanceCents: number }>;
  byCategory: Array<{
    categoryId: string | null;
    categoryName: string;
    color: string;
    totalCents: number;
    percentage: number;
  }>;
  monthlySeries: Array<{
    month: string;
    label: string;
    incomeCents: number;
    expenseCents: number;
    netCents: number;
  }>;
  recentTransactions: Transaction[];
  pendingTransactions: Transaction[];
  budgetAlerts: Array<{
    budgetId: string;
    categoryName: string;
    spentCents: number;
    limitCents: number;
    percent: number;
    level: 'WARNING' | 'EXCEEDED';
  }>;
  hasDemoData: boolean;
}

export interface WhatsAppConnectionStatus {
  provider: string;
  configured: boolean;
  webhookSecretConfigured: boolean;
  gatewayReachable: boolean;
  sessionStatus: 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING' | 'UNCONFIGURED' | 'ERROR';
  sessionIdMasked: string | null;
  gatewayBaseUrl: string | null;
  webhookEndpointPath: string;
  linkedPhoneMasked: string | null;
  linkedPhoneVerified: boolean;
  verificationCodeExpiresAt: string | null;
  lastMessageAt: string | null;
  lastMessageDirection: string | null;
  lastError: string | null;
  lastErrorGuidance: string | null;
  checkedAt: string;
}

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  PIX: 'Pix',
  CREDIT_CARD: 'Cartão de crédito',
  DEBIT_CARD: 'Cartão de débito',
  CARD: 'Cartão',
  CASH: 'Dinheiro',
  BOLETO: 'Boleto',
  TRANSFER: 'Transferência',
  OTHER: 'Outro',
};

export const STATUS_LABELS: Record<TransactionStatus, string> = {
  CONFIRMED: 'Confirmado',
  PENDING: 'Pendente',
  REJECTED: 'Rejeitado',
  REVERSED: 'Estornado',
};

export const ORIGIN_LABELS: Record<TransactionOrigin, string> = {
  APP: 'Aplicativo',
  WHATSAPP: 'WhatsApp',
  IMPORT: 'Importação CSV',
};

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  CHECKING: 'Conta corrente',
  SAVINGS: 'Poupança',
  CREDIT_CARD: 'Cartão de crédito',
  WALLET: 'Carteira',
  INVESTMENT: 'Investimento',
};
