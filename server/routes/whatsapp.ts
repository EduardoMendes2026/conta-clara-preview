import { Router } from 'express';
import { z } from 'zod';
import type { AppDatabase } from '../db/database.js';
import { writeAuditLog } from '../db/database.js';
import type { AppConfig } from '../config.js';
import {
  generateVerificationCode,
  maskPhone,
  normalizePhoneE164,
  randomId,
  sha256Hex,
} from '../security/crypto.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import type { WhatsAppGatewayAdapter } from '../whatsapp/adapter.js';
import { processInboundWhatsAppEvent } from '../whatsapp/processor.js';
import type { WhatsAppConnectionStatus } from '../../shared/types.js';

const startLinkSchema = z.object({
  phone: z.string().trim().min(10, 'Informe um número de WhatsApp com DDD.').max(25),
});

export function createWhatsAppWebhookRouter(
  db: AppDatabase,
  cfg: AppConfig,
  adapter: WhatsAppGatewayAdapter
) {
  const router = Router();
  const webhookRateLimit = createRateLimiter({ windowMs: 60 * 1000, max: 120, keyPrefix: 'wa-webhook' });

  router.post('/wa-akg', webhookRateLimit, async (req, res) => {
    const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body ?? {}));

    // 1. Verify HMAC-SHA256 signature from WA-AKG
    const sigCheck = adapter.verifyWebhookSignature(rawBody, req.headers);
    if (!sigCheck.valid) {
      res.status(401).json({ error: sigCheck.reason || 'Assinatura do webhook inválida.' });
      return;
    }

    // 2. Parse normalized event
    const event = adapter.parseWebhookPayload(req.body);

    // 3. Replay protection using payload timestamp
    const tsMs = Date.parse(event.timestampIso);
    if (Number.isFinite(tsMs)) {
      const driftSec = Math.abs(Date.now() - tsMs) / 1000;
      if (driftSec > cfg.WEBHOOK_REPLAY_WINDOW_SECONDS) {
        res.status(400).json({ error: 'Evento rejeitado: timestamp fora da janela permitida (proteção contra replay).' });
        return;
      }
    }

    // 4. Process idempotently
    try {
      const result = await processInboundWhatsAppEvent(db, cfg, adapter, event);
      res.status(result.httpStatus).json({
        ok: true,
        status: result.status,
        ...(result.transactionId ? { transactionId: result.transactionId } : {}),
      });
    } catch (err) {
      res.status(500).json({ error: 'Erro interno ao processar evento do webhook.' });
    }
  });

  return router;
}

export function createWhatsAppManagementRouter(
  db: AppDatabase,
  adapter: WhatsAppGatewayAdapter
) {
  const router = Router();

  router.get('/status', async (req, res) => {
    const userId = req.auth!.userId;
    const health = await adapter.checkHealth();
    const link = db
      .prepare('SELECT * FROM whatsapp_links WHERE user_id = ?')
      .get(userId) as Record<string, unknown> | undefined;

    const status: WhatsAppConnectionStatus = {
      provider: adapter.providerName,
      configured: health.configured,
      webhookSecretConfigured: adapter.isWebhookSecretConfigured(),
      gatewayReachable: health.reachable,
      sessionStatus: health.sessionStatus,
      sessionIdMasked: adapter.getSessionIdMasked(),
      gatewayBaseUrl: adapter.getGatewayBaseUrl(),
      webhookEndpointPath: '/api/webhooks/whatsapp/wa-akg',
      linkedPhoneMasked: link?.phone_e164 ? maskPhone(String(link.phone_e164)) : null,
      linkedPhoneVerified: Boolean(link?.verified),
      verificationCodeExpiresAt: link?.verification_expires_at ? String(link.verification_expires_at) : null,
      lastMessageAt: link?.last_message_at ? String(link.last_message_at) : null,
      lastMessageDirection: link?.last_message_direction ? String(link.last_message_direction) : null,
      lastError: (link?.last_error ? String(link.last_error) : null) || (health.sessionStatus === 'ERROR' || health.sessionStatus === 'UNCONFIGURED' ? health.detail : null),
      lastErrorGuidance: health.guidance,
      checkedAt: health.checkedAt,
    };

    res.json(status);
  });

  router.post('/link/start', (req, res) => {
    const parsed = startLinkSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Número inválido.' });
      return;
    }

    const phoneE164 = normalizePhoneE164(parsed.data.phone);
    if (!phoneE164) {
      res.status(400).json({ error: 'Formato de número inválido. Exemplo: (11) 99999-8888 ou 5511999998888.' });
      return;
    }

    const userId = req.auth!.userId;
    const conflict = db
      .prepare('SELECT user_id FROM whatsapp_links WHERE phone_e164 = ? AND user_id != ? AND verified = 1')
      .get(phoneE164, userId);
    if (conflict) {
      res.status(409).json({ error: 'Este número já está vinculado a outra conta.' });
      return;
    }

    const code = generateVerificationCode();
    const codeHash = sha256Hex(code);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const now = new Date().toISOString();

    const existing = db.prepare('SELECT id FROM whatsapp_links WHERE user_id = ?').get(userId) as
      | { id: string }
      | undefined;

    if (existing) {
      db.prepare(
        `UPDATE whatsapp_links
         SET phone_e164 = ?, phone_hash = ?, verified = 0,
             verification_code_hash = ?, verification_expires_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(phoneE164, sha256Hex(phoneE164), codeHash, expiresAt, now, existing.id);
    } else {
      db.prepare(
        `INSERT INTO whatsapp_links (
          id, user_id, phone_e164, phone_hash, verified,
          verification_code_hash, verification_expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`
      ).run(randomId(), userId, phoneE164, sha256Hex(phoneE164), codeHash, expiresAt, now, now);
    }

    writeAuditLog(db, {
      userId,
      action: 'WHATSAPP_LINK_CODE_GENERATED',
      entityType: 'whatsapp_link',
    });

    res.json({
      verificationCode: code,
      expiresAt,
      phoneMasked: maskPhone(phoneE164),
      instructions: `Envie exatamente a mensagem "${code}" do seu WhatsApp para o número conectado no WA-AKG para validar o vínculo.`,
    });
  });

  router.delete('/link', (req, res) => {
    const userId = req.auth!.userId;
    db.prepare('DELETE FROM whatsapp_links WHERE user_id = ?').run(userId);
    writeAuditLog(db, { userId, action: 'WHATSAPP_UNLINKED', entityType: 'whatsapp_link' });
    res.json({ ok: true });
  });

  router.post('/test', async (req, res) => {
    const health = await adapter.checkHealth();
    const userId = req.auth!.userId;
    const link = db
      .prepare('SELECT phone_e164, verified FROM whatsapp_links WHERE user_id = ?')
      .get(userId) as { phone_e164: string; verified: number } | undefined;

    if (!health.configured) {
      res.status(400).json({
        ok: false,
        error: health.detail,
        detail: health.detail,
        guidance: health.guidance,
      });
      return;
    }

    if (!health.reachable || health.sessionStatus !== 'CONNECTED') {
      res.status(502).json({
        ok: false,
        error: health.detail,
        detail: health.detail,
        guidance: health.guidance,
      });
      return;
    }

    if (link?.verified && link.phone_e164) {
      const sendRes = await adapter.sendTextMessage(
        link.phone_e164,
        'Teste de integração Conta Clara: conexão com o gateway WA-AKG validada com sucesso.'
      );
      if (!sendRes.sent) {
        res.status(502).json({
          ok: false,
          error: sendRes.error || 'Falha ao enviar mensagem de teste.',
          detail: sendRes.error || 'Falha ao enviar mensagem de teste.',
          guidance: 'Confirme se a sessão no WA-AKG está conectada ao aparelho e tente novamente.',
        });
        return;
      }
      res.json({ ok: true, detail: 'Conexão validada e mensagem de teste enviada para o seu número vinculado.' });
      return;
    }

    res.json({
      ok: true,
      detail: 'Gateway WA-AKG acessível e sessão conectada. Vincule e valide seu número para receber mensagens de teste.',
    });
  });

  router.post('/reconnect', async (req, res) => {
    const result = await adapter.requestSessionReconnect();
    writeAuditLog(db, {
      userId: req.auth!.userId,
      action: 'WHATSAPP_RECONNECT_REQUESTED',
      entityType: 'gateway',
      metadata: { ok: result.ok },
    });
    res.status(result.ok ? 200 : 502).json(result);
  });

  router.get('/messages', (req, res) => {
    const rows = db
      .prepare(
        `SELECT id, provider, direction, processing_status, received_at, expires_at
         FROM inbound_messages
         WHERE user_id = ?
         ORDER BY received_at DESC
         LIMIT 25`
      )
      .all(req.auth!.userId);
    res.json({ messages: rows });
  });

  return router;
}
