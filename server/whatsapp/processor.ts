import type { AppDatabase } from '../db/database.js';
import { writeAuditLog } from '../db/database.js';
import type { AppConfig } from '../config.js';
import { randomId, sha256Hex } from '../security/crypto.js';
import { logger } from '../security/logger.js';
import { formatBRL, formatDateBR } from '../../shared/format.js';
import { PAYMENT_METHOD_LABELS, type PaymentMethod, type TransactionType } from '../../shared/types.js';
import { createTransaction, undoLastTransactionChange, updateTransaction } from '../services/finance.js';
import { parseFinancialMessage } from '../services/nlp/parser.js';
import type { NormalizedInboundWebhookEvent, WhatsAppGatewayAdapter } from './adapter.js';

export interface WebhookProcessResult {
  httpStatus: number;
  status: 'PROCESSED' | 'DUPLICATE' | 'IGNORED' | 'UNAUTHORIZED_NUMBER' | 'LINKED' | 'TEST_OK';
  replyText?: string;
  transactionId?: string;
}

interface PendingConfirmationDraft {
  type: TransactionType;
  amountCents: number | null;
  description: string;
  originalText: string;
  occurredOn: string;
  paymentMethod: PaymentMethod;
  categoryId: string | null;
  categoryName: string | null;
  accountId: string | null;
  accountName: string | null;
  unmatchedAccountMention: string | null;
  confidence: number;
  suggestedCategories: string[];
}

function stripAccents(str: string): string {
  return str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function formatSummaryLine(draft: {
  type: TransactionType;
  amountCents: number;
  categoryName?: string | null;
  occurredOn: string;
  paymentMethod: PaymentMethod;
  accountName?: string | null;
}): string {
  const tipo = draft.type === 'INCOME' ? 'receita' : 'despesa';
  const valor = formatBRL(draft.amountCents);
  const cat = draft.categoryName ? ` em ${draft.categoryName}` : '';
  const data = formatDateBR(draft.occurredOn);
  const pm = draft.paymentMethod !== 'OTHER' ? `, via ${PAYMENT_METHOD_LABELS[draft.paymentMethod]}` : '';
  const acc = draft.accountName ? ` (${draft.accountName})` : '';
  return `${tipo} de ${valor}${cat} em ${data}${pm}${acc}`;
}

export async function processInboundWhatsAppEvent(
  db: AppDatabase,
  cfg: AppConfig,
  adapter: WhatsAppGatewayAdapter,
  event: NormalizedInboundWebhookEvent
): Promise<WebhookProcessResult> {
  const nowIso = new Date().toISOString();

  // 1. Handle test and connection.update events
  if (event.eventType === 'test') {
    db.prepare(
      'INSERT INTO gateway_health_events (id, provider, status, detail, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(randomId(), event.provider, 'TEST_WEBHOOK_OK', event.rawSummary || 'Test event', nowIso);
    return { httpStatus: 200, status: 'TEST_OK' };
  }

  if (event.eventType === 'connection.update') {
    db.prepare(
      'INSERT INTO gateway_health_events (id, provider, status, detail, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(randomId(), event.provider, event.connectionState || 'UNKNOWN', event.rawSummary || null, nowIso);
    return { httpStatus: 200, status: 'PROCESSED' };
  }

  if (event.eventType !== 'message.received') {
    return { httpStatus: 200, status: 'IGNORED' };
  }

  // 2. Ignore group messages, outgoing messages to other contacts, or empty non-text messages.
  // Allow self-chat ("Mensagem para você mesmo") when fromMe === true AND from === receiver.
  if (event.isGroup || (event.fromMe && !event.isSelfChat) || !event.fromPhoneE164 || !event.messageText?.trim()) {
    return { httpStatus: 200, status: 'IGNORED' };
  }

  const phoneE164 = event.fromPhoneE164;
  const phoneHash = sha256Hex(phoneE164);
  const text = event.messageText.trim();

  // 2b. Prevent infinite echo loops in self-chat: ignore if this text matches a recent bot reply to this phone
  if (event.isSelfChat) {
    const recentCutoff = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const recentBotReply = db
      .prepare(
        `SELECT 1 FROM inbound_messages
         WHERE sender_phone_hash = ? AND reply_text = ? AND received_at >= ?
         LIMIT 1`
      )
      .get(phoneHash, text, recentCutoff);
    if (recentBotReply) {
      return { httpStatus: 200, status: 'IGNORED' };
    }
  }

  // 3. Idempotent deduplication by (provider, external_event_id)
  const existingEvent = db
    .prepare('SELECT id FROM inbound_messages WHERE provider = ? AND external_event_id = ?')
    .get(event.provider, event.externalEventId);

  if (existingEvent) {
    logger.info('WhatsAppProcessor', 'Duplicate webhook event ignored', { provider: event.provider });
    return { httpStatus: 200, status: 'DUPLICATE' };
  }

  const inboundId = randomId();
  const defaultExpiresAt = new Date(
    Date.now() + cfg.DEFAULT_MESSAGE_RETENTION_DAYS * 24 * 60 * 60 * 1000
  ).toISOString();

  // Reserve event atomically to prevent concurrent duplicate processing
  try {
    db.prepare(
      `INSERT INTO inbound_messages (
        id, provider, external_event_id, user_id, sender_phone_hash,
        direction, message_text, processing_status, received_at, expires_at
      ) VALUES (?, ?, ?, NULL, ?, 'INBOUND', ?, 'RECEIVED', ?, ?)`
    ).run(inboundId, event.provider, event.externalEventId, phoneHash, text, nowIso, defaultExpiresAt);
  } catch {
    return { httpStatus: 200, status: 'DUPLICATE' };
  }

  // 4. Check if this message is a phone verification code ("CC-123456")
  const codeMatch = text.match(/\b(CC-\d{6})\b/i);
  if (codeMatch) {
    const codeHash = sha256Hex(codeMatch[1].toUpperCase());
    const linkRow = db
      .prepare(
        `SELECT * FROM whatsapp_links
         WHERE verification_code_hash = ? AND verification_expires_at > ?`
      )
      .get(codeHash, nowIso) as Record<string, unknown> | undefined;

    if (linkRow) {
      const userId = String(linkRow.user_id);
      // Ensure phone isn't already verified for a different user
      const conflict = db
        .prepare('SELECT user_id FROM whatsapp_links WHERE phone_e164 = ? AND user_id != ? AND verified = 1')
        .get(phoneE164, userId);

      if (conflict) {
        const reply = 'Este número já está vinculado a outra conta. Desvincule primeiro no aplicativo.';
        await finalizeInbound(db, adapter, inboundId, null, phoneE164, 'REJECTED_PHONE_CONFLICT', reply, event.externalEventId);
        return { httpStatus: 200, status: 'UNAUTHORIZED_NUMBER', replyText: reply };
      }

      db.prepare(
        `UPDATE whatsapp_links
         SET phone_e164 = ?, phone_hash = ?, verified = 1,
             verification_code_hash = NULL, verification_expires_at = NULL,
             last_message_at = ?, last_message_direction = 'INBOUND', last_error = NULL, updated_at = ?
         WHERE id = ?`
      ).run(phoneE164, phoneHash, nowIso, nowIso, String(linkRow.id));

      writeAuditLog(db, {
        userId,
        action: 'WHATSAPP_PHONE_VERIFIED',
        entityType: 'whatsapp_link',
        entityId: String(linkRow.id),
      });

      const reply =
        'Número vinculado com sucesso! Agora você pode enviar despesas e receitas por aqui, por exemplo: "Gastei 50 reais no mercado hoje no Pix".';
      await finalizeInbound(db, adapter, inboundId, userId, phoneE164, 'LINKED', reply, event.externalEventId);
      return { httpStatus: 200, status: 'LINKED', replyText: reply };
    }
  }

  // 5. Identify verified user by phone number — NEVER allow unauthorized numbers
  const userRow = db
    .prepare(
      `SELECT u.*, w.id AS link_id
       FROM whatsapp_links w
       JOIN users u ON u.id = w.user_id
       WHERE w.phone_e164 = ? AND w.verified = 1`
    )
    .get(phoneE164) as Record<string, unknown> | undefined;

  if (!userRow) {
    // Do NOT expose account info to unknown numbers; keep reply minimal & safe
    db.prepare('UPDATE inbound_messages SET processing_status = ?, message_text = NULL WHERE id = ?').run(
      'UNAUTHORIZED_SENDER',
      inboundId
    );
    writeAuditLog(db, {
      action: 'WHATSAPP_UNAUTHORIZED_SENDER',
      entityType: 'inbound_message',
      entityId: inboundId,
      metadata: { senderHashPrefix: phoneHash.slice(0, 10) },
    });
    return { httpStatus: 200, status: 'UNAUTHORIZED_NUMBER' };
  }

  const userId = String(userRow.id);
  const timezone = String(userRow.timezone || cfg.DEFAULT_TIMEZONE);
  const autoConfirmLowRisk = Boolean(userRow.auto_confirm_low_risk);
  const lowRiskLimitCents = Number(userRow.low_risk_limit_cents ?? 50000);
  const retentionDays = Number(userRow.message_retention_days ?? cfg.DEFAULT_MESSAGE_RETENTION_DAYS);
  const userExpiresAt = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000).toISOString();

  db.prepare('UPDATE inbound_messages SET user_id = ?, expires_at = ? WHERE id = ?').run(userId, userExpiresAt, inboundId);
  db.prepare(
    'UPDATE whatsapp_links SET last_message_at = ?, last_message_direction = ?, updated_at = ? WHERE user_id = ?'
  ).run(nowIso, 'INBOUND', nowIso, userId);

  const categories = db
    .prepare('SELECT id, name, type FROM categories WHERE user_id = ?')
    .all(userId) as Array<{ id: string; name: string; type: TransactionType }>;
  const accounts = db
    .prepare('SELECT id, name, institution, type FROM accounts WHERE user_id = ?')
    .all(userId) as Array<{ id: string; name: string; institution: string | null; type: string }>;

  // 6. Check if there is an open pending confirmation waiting for user reply
  const openPending = db
    .prepare(
      `SELECT * FROM pending_confirmations
       WHERE user_id = ? AND status = 'OPEN' AND expires_at > ?
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(userId, nowIso) as Record<string, unknown> | undefined;

  if (openPending) {
    const handled = await tryHandlePendingReply(db, adapter, {
      userId,
      phoneE164,
      inboundId,
      externalEventId: event.externalEventId,
      text,
      pending: openPending,
      categories,
      accounts,
    });
    if (handled) return handled;
  }

  // 7. Parse message in Brazilian Portuguese
  const parsed = parseFinancialMessage(text, { timezone, categories, accounts });
  db.prepare('UPDATE inbound_messages SET parsed_json = ? WHERE id = ?').run(JSON.stringify(parsed), inboundId);

  if (parsed.kind === 'UNDO_LAST') {
    const clause = parsed.targetType ? 'AND type = ?' : '';
    const params = parsed.targetType ? [userId, parsed.targetType] : [userId];
    const lastTx = db
      .prepare(
        `SELECT id, amount_cents, description, type FROM transactions
         WHERE user_id = ? AND status IN ('CONFIRMED', 'PENDING') ${clause}
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(...params) as { id: string; amount_cents: number; description: string; type: TransactionType } | undefined;

    if (!lastTx) {
      const reply = 'Não encontrei nenhum lançamento recente para desfazer.';
      await finalizeInbound(db, adapter, inboundId, userId, phoneE164, 'NO_TARGET', reply, event.externalEventId);
      return { httpStatus: 200, status: 'PROCESSED', replyText: reply };
    }

    undoLastTransactionChange(db, userId, lastTx.id, 'WHATSAPP');
    const reply = `Pronto! Desfiz o último lançamento (${formatBRL(lastTx.amount_cents)} - ${lastTx.description}).`;
    await finalizeInbound(db, adapter, inboundId, userId, phoneE164, 'UNDONE', reply, event.externalEventId);
    return { httpStatus: 200, status: 'PROCESSED', replyText: reply, transactionId: lastTx.id };
  }

  if (parsed.kind === 'EDIT_LAST_AMOUNT') {
    const clause = parsed.targetType ? 'AND type = ?' : '';
    const params = parsed.targetType ? [userId, parsed.targetType] : [userId];
    const lastTx = db
      .prepare(
        `SELECT id, amount_cents, description FROM transactions
         WHERE user_id = ? AND status IN ('CONFIRMED', 'PENDING') ${clause}
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(...params) as { id: string; amount_cents: number; description: string } | undefined;

    if (!lastTx) {
      const reply = 'Não encontrei um lançamento recente para corrigir.';
      await finalizeInbound(db, adapter, inboundId, userId, phoneE164, 'NO_TARGET', reply, event.externalEventId);
      return { httpStatus: 200, status: 'PROCESSED', replyText: reply };
    }

    updateTransaction(db, userId, lastTx.id, { amountCents: parsed.amountCents }, 'WHATSAPP');
    const reply = `Atualizei "${lastTx.description}" de ${formatBRL(lastTx.amount_cents)} para ${formatBRL(parsed.amountCents)}.`;
    await finalizeInbound(db, adapter, inboundId, userId, phoneE164, 'EDITED', reply, event.externalEventId);
    return { httpStatus: 200, status: 'PROCESSED', replyText: reply, transactionId: lastTx.id };
  }

  if (parsed.kind !== 'CREATE_TRANSACTION') {
    const reply =
      'Não consegui identificar um lançamento nessa mensagem. Tente algo como: "Gastei 50 no mercado hoje no Pix" ou "Recebi 3500 de salário".';
    await finalizeInbound(db, adapter, inboundId, userId, phoneE164, 'UNPARSED', reply, event.externalEventId);
    return { httpStatus: 200, status: 'PROCESSED', replyText: reply };
  }

  // 8. Missing amount -> ask only for the amount (do NOT silently register)
  if (!parsed.amountCents) {
    const reply = 'Não consegui identificar o valor do lançamento. Pode enviar novamente informando o valor em reais?';
    await finalizeInbound(db, adapter, inboundId, userId, phoneE164, 'NEEDS_AMOUNT', reply, event.externalEventId);
    return { httpStatus: 200, status: 'PROCESSED', replyText: reply };
  }

  const draft: PendingConfirmationDraft = {
    type: parsed.type,
    amountCents: parsed.amountCents,
    description: parsed.description,
    originalText: text,
    occurredOn: parsed.occurredOn,
    paymentMethod: parsed.paymentMethod,
    categoryId: parsed.categoryId,
    categoryName: parsed.categoryName,
    accountId: parsed.accountId,
    accountName: parsed.accountName,
    unmatchedAccountMention: parsed.unmatchedAccountMention,
    confidence: parsed.overallConfidence,
    suggestedCategories: parsed.suggestedCategories,
  };

  // 9. Decide between auto-confirm (only low-risk, unambiguous, user-opted-in) vs pending confirmation
  const isLowRisk =
    parsed.ambiguities.length === 0 &&
    parsed.overallConfidence >= 0.85 &&
    parsed.amountCents <= lowRiskLimitCents;

  if (autoConfirmLowRisk && isLowRisk) {
    const [tx] = createTransaction(db, {
      userId,
      type: draft.type,
      amountCents: draft.amountCents!,
      description: draft.description,
      originalText: draft.originalText,
      occurredOn: draft.occurredOn,
      categoryId: draft.categoryId,
      accountId: draft.accountId,
      paymentMethod: draft.paymentMethod,
      origin: 'WHATSAPP',
      status: 'CONFIRMED',
      confidence: draft.confidence,
      inboundMessageId: inboundId,
      idempotencyKey: `wa:${event.provider}:${event.externalEventId}`,
    });

    const summary = formatSummaryLine({
      type: draft.type,
      amountCents: draft.amountCents!,
      categoryName: draft.categoryName,
      occurredOn: draft.occurredOn,
      paymentMethod: draft.paymentMethod,
      accountName: draft.accountName,
    });
    const reply = `Registrei: ${summary}.`;
    await finalizeInbound(db, adapter, inboundId, userId, phoneE164, 'AUTO_CONFIRMED', reply, event.externalEventId);
    return { httpStatus: 200, status: 'PROCESSED', replyText: reply, transactionId: tx.id };
  }

  // Otherwise create transaction as PENDING and ask only the needed question
  const [pendingTx] = createTransaction(db, {
    userId,
    type: draft.type,
    amountCents: draft.amountCents!,
    description: draft.description,
    originalText: draft.originalText,
    occurredOn: draft.occurredOn,
    categoryId: draft.categoryId,
    accountId: draft.accountId,
    paymentMethod: draft.paymentMethod,
    origin: 'WHATSAPP',
    status: 'PENDING',
    confidence: draft.confidence,
    inboundMessageId: inboundId,
    idempotencyKey: `wa:${event.provider}:${event.externalEventId}`,
  });

  let questionType = 'CONFIRM_ALL';
  let questionText: string;

  if (parsed.ambiguities.includes('ACCOUNT') && draft.unmatchedAccountMention) {
    questionType = 'CLARIFY_ACCOUNT';
    questionText = `Não encontrei uma conta "${draft.unmatchedAccountMention}" cadastrada. Quer registrar ${formatBRL(draft.amountCents!)} sem vincular a uma conta? Responda "sim" ou "cancelar".`;
  } else if (parsed.ambiguities.includes('CATEGORY')) {
    questionType = 'CLARIFY_CATEGORY';
    const opts = draft.suggestedCategories.slice(0, 2);
    questionText =
      opts.length >= 2
        ? `Entendi ${formatBRL(draft.amountCents!)}, mas fiquei em dúvida sobre a categoria. Foi ${opts[0]} ou ${opts[1]}?`
        : `Entendi ${formatBRL(draft.amountCents!)}, mas não identifiquei a categoria. Qual categoria devo usar?`;
  } else {
    const summary = formatSummaryLine({
      type: draft.type,
      amountCents: draft.amountCents!,
      categoryName: draft.categoryName,
      occurredOn: draft.occurredOn,
      paymentMethod: draft.paymentMethod,
      accountName: draft.accountName,
    });
    questionText = `Preparei: ${summary}. Responda "sim" para confirmar ou "cancelar" para descartar.`;
  }

  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  db.prepare(
    `INSERT INTO pending_confirmations (
      id, user_id, transaction_id, inbound_message_id, question_type,
      question_text, options_json, draft_json, status, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?)`
  ).run(
    randomId(),
    userId,
    pendingTx.id,
    inboundId,
    questionType,
    questionText,
    JSON.stringify(draft.suggestedCategories),
    JSON.stringify(draft),
    expiresAt,
    nowIso
  );

  await finalizeInbound(db, adapter, inboundId, userId, phoneE164, 'AWAITING_CONFIRMATION', questionText, event.externalEventId);
  return { httpStatus: 200, status: 'PROCESSED', replyText: questionText, transactionId: pendingTx.id };
}

async function tryHandlePendingReply(
  db: AppDatabase,
  adapter: WhatsAppGatewayAdapter,
  args: {
    userId: string;
    phoneE164: string;
    inboundId: string;
    externalEventId: string;
    text: string;
    pending: Record<string, unknown>;
    categories: Array<{ id: string; name: string; type: TransactionType }>;
    accounts: Array<{ id: string; name: string; institution: string | null; type: string }>;
  }
): Promise<WebhookProcessResult | null> {
  const norm = stripAccents(args.text);
  const pendingId = String(args.pending.id);
  const txId = args.pending.transaction_id ? String(args.pending.transaction_id) : null;
  const questionType = String(args.pending.question_type);
  const draft = JSON.parse(String(args.pending.draft_json)) as PendingConfirmationDraft;
  const nowIso = new Date().toISOString();

  // Cancel / reject
  if (/^(nao|cancelar|cancela|descartar|descarta|errado)$/.test(norm)) {
    db.prepare("UPDATE pending_confirmations SET status = 'CANCELLED', resolved_at = ? WHERE id = ?").run(
      nowIso,
      pendingId
    );
    if (txId) {
      updateTransaction(db, args.userId, txId, { status: 'REJECTED' }, 'WHATSAPP');
    }
    const reply = 'Tudo bem, cancelei esse lançamento pendente.';
    await finalizeInbound(db, adapter, args.inboundId, args.userId, args.phoneE164, 'CANCELLED_PENDING', reply, args.externalEventId);
    return { httpStatus: 200, status: 'PROCESSED', replyText: reply, transactionId: txId ?? undefined };
  }

  // Confirm yes ("sim", "confirmar", "pode", "sem conta")
  if (/^(sim|confirmar|confirma|ok|pode|sem conta|beleza|certo)$/.test(norm)) {
    db.prepare("UPDATE pending_confirmations SET status = 'RESOLVED', resolved_at = ? WHERE id = ?").run(
      nowIso,
      pendingId
    );
    if (txId) {
      updateTransaction(db, args.userId, txId, { status: 'CONFIRMED' }, 'WHATSAPP');
    }
    const summary = formatSummaryLine({
      type: draft.type,
      amountCents: draft.amountCents || 0,
      categoryName: draft.categoryName,
      occurredOn: draft.occurredOn,
      paymentMethod: draft.paymentMethod,
      accountName: questionType === 'CLARIFY_ACCOUNT' ? null : draft.accountName,
    });
    const reply = `Confirmado! Registrei: ${summary}.`;
    await finalizeInbound(db, adapter, args.inboundId, args.userId, args.phoneE164, 'CONFIRMED_PENDING', reply, args.externalEventId);
    return { httpStatus: 200, status: 'PROCESSED', replyText: reply, transactionId: txId ?? undefined };
  }

  // Category clarification reply (e.g. "Mercado" or "Restaurante")
  if (questionType === 'CLARIFY_CATEGORY') {
    const matchedCat = args.categories.find(
      (c) =>
        c.type === draft.type &&
        (stripAccents(c.name) === norm || stripAccents(c.name).includes(norm) || norm.includes(stripAccents(c.name).split('/')[0].trim()))
    );
    if (matchedCat) {
      db.prepare("UPDATE pending_confirmations SET status = 'RESOLVED', resolved_at = ? WHERE id = ?").run(
        nowIso,
        pendingId
      );
      if (txId) {
        updateTransaction(db, args.userId, txId, { categoryId: matchedCat.id, status: 'CONFIRMED' }, 'WHATSAPP');
      }
      const summary = formatSummaryLine({
        type: draft.type,
        amountCents: draft.amountCents || 0,
        categoryName: matchedCat.name,
        occurredOn: draft.occurredOn,
        paymentMethod: draft.paymentMethod,
        accountName: draft.accountName,
      });
      const reply = `Perfeito! Registrei: ${summary}.`;
      await finalizeInbound(db, adapter, args.inboundId, args.userId, args.phoneE164, 'CLARIFIED_CATEGORY', reply, args.externalEventId);
      return { httpStatus: 200, status: 'PROCESSED', replyText: reply, transactionId: txId ?? undefined };
    }
  }

  // If the user sent a completely new financial message instead of answering, let the main parser handle it
  return null;
}

async function finalizeInbound(
  db: AppDatabase,
  adapter: WhatsAppGatewayAdapter,
  inboundId: string,
  userId: string | null,
  phoneE164: string,
  status: string,
  replyText: string,
  quotedMessageId?: string
) {
  db.prepare('UPDATE inbound_messages SET processing_status = ?, reply_text = ? WHERE id = ?').run(
    status,
    replyText,
    inboundId
  );

  if (adapter.isConfigured()) {
    const sent = await adapter.sendTextMessage(phoneE164, replyText, quotedMessageId);
    if (sent.sent && sent.externalMessageId) {
      try {
        db.prepare(
          `INSERT OR IGNORE INTO inbound_messages (
            id, provider, external_event_id, user_id, sender_phone_hash,
            direction, message_text, processing_status, reply_text, received_at
          ) VALUES (?, ?, ?, ?, ?, 'OUTBOUND', NULL, 'SENT_REPLY', ?, ?)`
        ).run(
          randomId(),
          adapter.providerName,
          sent.externalMessageId,
          userId,
          sha256Hex(phoneE164),
          replyText,
          new Date().toISOString()
        );
      } catch {
        // ignore duplicate
      }
    }
    if (!sent.sent && userId) {
      db.prepare('UPDATE whatsapp_links SET last_error = ?, updated_at = ? WHERE user_id = ?').run(
        sent.error || 'Erro ao responder pelo gateway WA-AKG',
        new Date().toISOString(),
        userId
      );
    } else if (sent.sent && userId) {
      db.prepare('UPDATE whatsapp_links SET last_error = NULL, updated_at = ? WHERE user_id = ?').run(
        new Date().toISOString(),
        userId
      );
    }
  }
}
