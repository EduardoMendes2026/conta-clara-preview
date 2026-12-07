import { getTodayInTimezone, parseCurrencyToCents, shiftDateDays } from '../../../shared/format.js';
import type { PaymentMethod, TransactionType } from '../../../shared/types.js';

export interface ParserContext {
  timezone: string;
  now?: Date;
  categories: Array<{ id: string; name: string; type: TransactionType }>;
  accounts: Array<{ id: string; name: string; institution: string | null; type: string }>;
}

export type ParsedIntent =
  | { kind: 'UNDO_LAST'; targetType?: TransactionType; confidence: number }
  | { kind: 'EDIT_LAST_AMOUNT'; amountCents: number; targetType?: TransactionType; confidence: number }
  | { kind: 'LINK_VERIFICATION'; code: string }
  | {
      kind: 'CREATE_TRANSACTION';
      type: TransactionType;
      amountCents: number | null;
      description: string;
      occurredOn: string;
      paymentMethod: PaymentMethod;
      categoryId: string | null;
      categoryName: string | null;
      categoryConfidence: number;
      suggestedCategories: string[];
      accountId: string | null;
      accountName: string | null;
      unmatchedAccountMention: string | null;
      overallConfidence: number;
      ambiguities: Array<'AMOUNT' | 'CATEGORY' | 'ACCOUNT'>;
    }
  | { kind: 'UNKNOWN' };

function stripAccents(str: string): string {
  return str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

const EXPENSE_VERBS = /\b(gastei|paguei|comprei|abasteci|almocei|jantei|pedi|transferi|pixei|depositei|saquei|assinei|despesa|gasto|conta de|fatura)\b/i;
const INCOME_VERBS = /\b(recebi|ganhei|entrou|salario|salário|freela|freelance|reembolso|rendimento|dividendo|receita|venda|vendi|pix recebido)\b/i;

const CATEGORY_RULES: Array<{
  categoryKeywords: string[];
  type: TransactionType;
  patterns: RegExp[];
  confidence: number;
}> = [
  {
    categoryKeywords: ['mercado', 'alimentacao'],
    type: 'EXPENSE',
    patterns: [/\b(mercado|supermercado|atacadao|atacadão|hortifruti|feira|padaria|acougue|açougue|sacolao|sacolão|compras do mes|carrefour|assai|assaí|pao de acucar)\b/i],
    confidence: 0.95,
  },
  {
    categoryKeywords: ['restaurante'],
    type: 'EXPENSE',
    patterns: [/\b(restaurante|almoco|almoço|jantar|janta|lanche|ifood|rappi|cafe|café|pizzaria|hamburguer|hambúrguer|sushi|bar|churrasco|marmita)\b/i],
    confidence: 0.9,
  },
  {
    categoryKeywords: ['transporte'],
    type: 'EXPENSE',
    patterns: [/\b(uber|99|taxi|táxi|gasolina|etanol|diesel|abasteci|abastecimento|posto|combustivel|combustível|estacionamento|pedagio|pedágio|onibus|ônibus|metro|metrô|passagem)\b/i],
    confidence: 0.94,
  },
  {
    categoryKeywords: ['contas e internet', 'contas'],
    type: 'EXPENSE',
    patterns: [/\b(internet|luz|energia|agua|água|telefone|celular|vivo|claro|tim|oi|gas|gás|iptu|netflix|spotify|assinatura)\b/i],
    confidence: 0.93,
  },
  {
    categoryKeywords: ['moradia'],
    type: 'EXPENSE',
    patterns: [/\b(aluguel|condominio|condomínio|financiamento|reforma|manutencao|manutenção|moveis|móveis)\b/i],
    confidence: 0.94,
  },
  {
    categoryKeywords: ['saude', 'saúde'],
    type: 'EXPENSE',
    patterns: [/\b(farmacia|farmácia|remedio|remédio|medico|médico|consulta|exame|dentista|plano de saude|hospital|terapia|academia)\b/i],
    confidence: 0.93,
  },
  {
    categoryKeywords: ['lazer'],
    type: 'EXPENSE',
    patterns: [/\b(cinema|show|ingresso|viagem|hotel|parque|jogo|game|teatro|passeio)\b/i],
    confidence: 0.88,
  },
  {
    categoryKeywords: ['educacao', 'educação'],
    type: 'EXPENSE',
    patterns: [/\b(curso|faculdade|escola|mensalidade|livro|livros|apostila|material escolar)\b/i],
    confidence: 0.91,
  },
  {
    categoryKeywords: ['compras'],
    type: 'EXPENSE',
    patterns: [/\b(roupa|roupas|tenis|tênis|sapato|amazon|mercado livre|shopee|shein|presente|eletronico|eletrônico)\b/i],
    confidence: 0.86,
  },
  {
    categoryKeywords: ['salario', 'salário'],
    type: 'INCOME',
    patterns: [/\b(salario|salário|holerite|pagamento mensal|adiantamento|decimo terceiro|13o|13º|ferias|férias)\b/i],
    confidence: 0.96,
  },
  {
    categoryKeywords: ['freelance', 'extra'],
    type: 'INCOME',
    patterns: [/\b(freela|freelance|projeto|consultoria|servico|serviço|bico|comissao|comissão|extra|venda|vendi)\b/i],
    confidence: 0.9,
  },
  {
    categoryKeywords: ['investimentos'],
    type: 'INCOME',
    patterns: [/\b(dividendo|dividendos|rendimento|juros|cdb|tesouro|acao|ação|fii)\b/i],
    confidence: 0.92,
  },
  {
    categoryKeywords: ['reembolso'],
    type: 'INCOME',
    patterns: [/\b(reembolso|estorno|devolucao|devolução|cashback)\b/i],
    confidence: 0.93,
  },
];

const KNOWN_BANKS_FOR_UNMATCHED_DETECTION = [
  'nubank',
  'itau',
  'itaú',
  'bradesco',
  'santander',
  'inter',
  'c6',
  'caixa',
  'banco do brasil',
  'bb',
  'xp',
  'btg',
  'picpay',
  'mercado pago',
  'sicredi',
  'sicoob',
  'will',
  'neon',
];

function extractAmountCents(text: string): number | null {
  // Prefer R$ prefixed or explicit number with reais/decimals
  const patterns = [
    /R\$\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})|\d+(?:[.,]\d{1,2})?)/i,
    /(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})|\d+(?:[.,]\d{1,2})?)\s*(?:reais|real|brl)\b/i,
    /\b(?:gastei|paguei|comprei|abasteci|recebi|ganhei|para|por|de|em)\s+(?:r\$\s*)?(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})|\d+(?:[.,]\d{1,2})?)\b/i,
    /\b(\d+(?:,\d{2}))\b/,
    /\b(\d+(?:\.\d{3})+)\b/,
    /\b(\d{1,6})\b/,
  ];

  // Remove date patterns like 15/11/2026 or "dia 15" so day numbers aren't mistaken for amounts
  const withoutDates = text
    .replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, ' ')
    .replace(/\bdia\s+\d{1,2}\b/gi, ' ');

  for (const re of patterns) {
    const m = withoutDates.match(re);
    if (m && m[1]) {
      const cents = parseCurrencyToCents(m[1]);
      if (cents && cents > 0) return cents;
    }
  }
  return null;
}

function extractDate(text: string, timezone: string, now?: Date): string {
  const today = getTodayInTimezone(timezone, now);
  const norm = stripAccents(text);

  if (/\banteontem\b/.test(norm)) {
    return shiftDateDays(today, -2);
  }
  if (/\bontem\b/.test(norm)) {
    return shiftDateDays(today, -1);
  }
  if (/\bhoje\b/.test(norm)) {
    return today;
  }

  // DD/MM/YYYY or DD/MM
  const dmy = norm.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    let year = dmy[3] ? Number(dmy[3]) : Number(today.slice(0, 4));
    if (year < 100) year += 2000;
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // "dia 15"
  const diaMatch = norm.match(/\bdia\s+(\d{1,2})\b/);
  if (diaMatch) {
    const day = Number(diaMatch[1]);
    if (day >= 1 && day <= 31) {
      return `${today.slice(0, 7)}-${String(day).padStart(2, '0')}`;
    }
  }

  return today;
}

function extractPaymentMethod(text: string): PaymentMethod {
  const norm = stripAccents(text);
  if (/\bpix\b/.test(norm)) return 'PIX';
  if (/\b(credito|cartao de credito)\b/.test(norm)) return 'CREDIT_CARD';
  if (/\b(debito|cartao de debito)\b/.test(norm)) return 'DEBIT_CARD';
  if (/\bcartao\b/.test(norm)) return 'CARD';
  if (/\b(dinheiro|especie)\b/.test(norm)) return 'CASH';
  if (/\bboleto\b/.test(norm)) return 'BOLETO';
  if (/\b(transferencia|ted|doc)\b/.test(norm)) return 'TRANSFER';
  return 'OTHER';
}

function matchUserAccount(
  text: string,
  accounts: ParserContext['accounts']
): { accountId: string | null; accountName: string | null; unmatchedMention: string | null } {
  const norm = stripAccents(text);

  for (const acc of accounts) {
    const accNorm = stripAccents(acc.name).replace(/\s*\(demo\)\s*/g, '').trim();
    const instNorm = acc.institution ? stripAccents(acc.institution).trim() : '';

    if (accNorm.length >= 2 && norm.includes(accNorm)) {
      return { accountId: acc.id, accountName: acc.name, unmatchedMention: null };
    }
    if (instNorm.length >= 2 && norm.includes(instNorm)) {
      return { accountId: acc.id, accountName: acc.name, unmatchedMention: null };
    }
  }

  // Check if user mentioned a known bank/card name that isn't registered
  for (const bank of KNOWN_BANKS_FOR_UNMATCHED_DETECTION) {
    const bankNorm = stripAccents(bank);
    const re = new RegExp(`\\b${bankNorm.replace(/\s+/g, '\\s+')}\\b`, 'i');
    if (re.test(norm)) {
      const formatted = bank.charAt(0).toUpperCase() + bank.slice(1);
      return { accountId: null, accountName: null, unmatchedMention: formatted };
    }
  }

  return { accountId: null, accountName: null, unmatchedMention: null };
}

function matchCategory(
  text: string,
  type: TransactionType,
  categories: ParserContext['categories']
): { categoryId: string | null; categoryName: string | null; confidence: number; suggestions: string[] } {
  const norm = stripAccents(text);
  const typeCategories = categories.filter((c) => c.type === type);

  // 1. Direct match against user's category names
  for (const cat of typeCategories) {
    const catParts = stripAccents(cat.name)
      .split(/[/,&-]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 3);
    for (const part of catParts) {
      if (new RegExp(`\\b${part}\\b`, 'i').test(norm)) {
        return { categoryId: cat.id, categoryName: cat.name, confidence: 0.95, suggestions: [] };
      }
    }
  }

  // 2. Keyword rule match
  for (const rule of CATEGORY_RULES) {
    if (rule.type !== type) continue;
    if (rule.patterns.some((p) => p.test(text) || p.test(norm))) {
      const matched = typeCategories.find((c) => {
        const cn = stripAccents(c.name);
        return rule.categoryKeywords.some((kw) => cn.includes(stripAccents(kw)));
      });
      if (matched) {
        return { categoryId: matched.id, categoryName: matched.name, confidence: rule.confidence, suggestions: [] };
      }
    }
  }

  // 3. Ambiguous category — suggest top 2 likely categories
  const suggestions =
    type === 'EXPENSE'
      ? typeCategories
          .filter((c) => /mercado|restaurante|compras|transporte/i.test(c.name))
          .slice(0, 2)
          .map((c) => c.name)
      : typeCategories.slice(0, 2).map((c) => c.name);

  return {
    categoryId: null,
    categoryName: null,
    confidence: 0.35,
    suggestions: suggestions.length > 0 ? suggestions : type === 'EXPENSE' ? ['Mercado / Alimentação', 'Restaurante'] : ['Salário', 'Freelance / Extra'],
  };
}

function buildCleanDescription(text: string, categoryName: string | null, type: TransactionType): string {
  const cleaned = text.trim().replace(/[.!?]+$/, '');
  if (cleaned.length <= 70) {
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }
  if (categoryName) {
    return `${type === 'INCOME' ? 'Receita' : 'Despesa'} - ${categoryName}`;
  }
  return cleaned.slice(0, 67) + '...';
}

export function parseFinancialMessage(rawText: string, ctx: ParserContext): ParsedIntent {
  const text = rawText.trim();
  if (!text) return { kind: 'UNKNOWN' };

  // 1. Account linking verification code (e.g. "CC-123456" or "vincular CC-123456")
  const codeMatch = text.match(/\b(CC-\d{6})\b/i);
  if (codeMatch) {
    return { kind: 'LINK_VERIFICATION', code: codeMatch[1].toUpperCase() };
  }

  const norm = stripAccents(text);

  // 2. Undo last transaction
  if (/\b(desfaz|desfazer|cancela|cancelar|apaga|apagar|estorna|estornar|remove|remover)\b.*\b(ultimo|ultima|lancamento|despesa|receita|registro)\b/.test(norm)) {
    const targetType: TransactionType | undefined = /\bdespesa\b/.test(norm)
      ? 'EXPENSE'
      : /\breceita\b/.test(norm)
        ? 'INCOME'
        : undefined;
    return { kind: 'UNDO_LAST', targetType, confidence: 0.96 };
  }

  // 3. Edit last transaction amount ("Corrige a última despesa para 220")
  if (/\b(corrige|corrigir|altera|alterar|muda|mudar|edita|editar|ajusta|ajustar)\b.*\b(ultimo|ultima|lancamento|despesa|receita)\b/.test(norm)) {
    const amountCents = extractAmountCents(text);
    if (amountCents && amountCents > 0) {
      const targetType: TransactionType | undefined = /\bdespesa\b/.test(norm)
        ? 'EXPENSE'
        : /\breceita\b/.test(norm)
          ? 'INCOME'
          : undefined;
      return { kind: 'EDIT_LAST_AMOUNT', amountCents, targetType, confidence: 0.95 };
    }
  }

  // 4. Determine transaction type
  const hasIncomeSignal = INCOME_VERBS.test(norm);
  const hasExpenseSignal = EXPENSE_VERBS.test(norm);
  const amountCents = extractAmountCents(text);

  if (!hasIncomeSignal && !hasExpenseSignal && !amountCents) {
    return { kind: 'UNKNOWN' };
  }

  const type: TransactionType = hasIncomeSignal && !hasExpenseSignal ? 'INCOME' : 'EXPENSE';
  const occurredOn = extractDate(text, ctx.timezone, ctx.now);
  const paymentMethod = extractPaymentMethod(text);
  const cat = matchCategory(text, type, ctx.categories);
  const acc = matchUserAccount(text, ctx.accounts);

  const ambiguities: Array<'AMOUNT' | 'CATEGORY' | 'ACCOUNT'> = [];
  if (!amountCents) ambiguities.push('AMOUNT');
  if (!cat.categoryId || cat.confidence < 0.75) ambiguities.push('CATEGORY');
  if (acc.unmatchedMention) ambiguities.push('ACCOUNT');

  let overallConfidence = 0.5;
  if (amountCents) overallConfidence += 0.25;
  if (hasExpenseSignal || hasIncomeSignal) overallConfidence += 0.1;
  overallConfidence = Math.min(0.99, (overallConfidence + cat.confidence) / 2);
  if (ambiguities.length > 0) {
    overallConfidence = Math.min(overallConfidence, 0.72);
  }

  return {
    kind: 'CREATE_TRANSACTION',
    type,
    amountCents,
    description: buildCleanDescription(text, cat.categoryName, type),
    occurredOn,
    paymentMethod,
    categoryId: cat.categoryId,
    categoryName: cat.categoryName,
    categoryConfidence: cat.confidence,
    suggestedCategories: cat.suggestions,
    accountId: acc.accountId,
    accountName: acc.accountName,
    unmatchedAccountMention: acc.unmatchedMention,
    overallConfidence: Number(overallConfidence.toFixed(2)),
    ambiguities,
  };
}
