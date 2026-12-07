import { Router } from 'express';
import { z } from 'zod';
import type { AppDatabase } from '../db/database.js';
import { seedDefaultCategoriesForUser, writeAuditLog } from '../db/database.js';
import type { AppConfig } from '../config.js';
import { hashPassword, randomId, randomToken, sha256Hex, verifyPassword } from '../security/crypto.js';
import { SESSION_COOKIE_NAME } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { clearDemoDataForUser } from '../services/finance.js';
import type { UserProfile } from '../../shared/types.js';

const registerSchema = z.object({
  name: z.string().trim().min(2, 'Informe seu nome completo.').max(120),
  email: z.string().trim().email('Informe um e-mail válido.').max(180),
  password: z.string().min(8, 'A senha deve ter pelo menos 8 caracteres.').max(128),
  timezone: z.string().trim().min(3).max(60).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email('E-mail inválido.'),
  password: z.string().min(1, 'Informe sua senha.'),
});

const recoveryRequestSchema = z.object({
  email: z.string().trim().email('Informe um e-mail válido.'),
});

const recoveryResetSchema = z.object({
  token: z.string().min(16, 'Token de recuperação inválido.'),
  newPassword: z.string().min(8, 'A nova senha deve ter pelo menos 8 caracteres.').max(128),
});

const profileUpdateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  timezone: z.string().trim().min(3).max(60).optional(),
  autoConfirmLowRisk: z.boolean().optional(),
  lowRiskLimitCents: z.number().int().min(100).max(100_000_000).optional(),
  messageRetentionDays: z.number().int().min(1).max(3650).optional(),
  hideBalancesByDefault: z.boolean().optional(),
  onboardingCompleted: z.boolean().optional(),
});

function getUserProfile(db: AppDatabase, userId: string): UserProfile | null {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const hasDemo = db.prepare('SELECT 1 FROM accounts WHERE user_id = ? AND is_demo = 1 LIMIT 1').get(userId);
  return {
    id: String(row.id),
    name: String(row.name),
    email: String(row.email),
    timezone: String(row.timezone),
    autoConfirmLowRisk: Boolean(row.auto_confirm_low_risk),
    lowRiskLimitCents: Number(row.low_risk_limit_cents),
    messageRetentionDays: Number(row.message_retention_days),
    hideBalancesByDefault: Boolean(row.hide_balances_by_default),
    onboardingCompleted: Boolean(row.onboarding_completed),
    hasDemoData: Boolean(hasDemo),
    createdAt: String(row.created_at),
  };
}

function createSessionForUser(
  db: AppDatabase,
  cfg: AppConfig,
  userId: string,
  userAgent: string | undefined
): { rawToken: string; csrfToken: string; expiresAt: Date } {
  const rawToken = randomToken(32);
  const csrfToken = randomToken(24);
  const expiresAt = new Date(Date.now() + cfg.SESSION_TTL_HOURS * 60 * 60 * 1000);
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO sessions (id, user_id, token_hash, csrf_token, user_agent, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(randomId(), userId, sha256Hex(rawToken), csrfToken, (userAgent || '').slice(0, 200), expiresAt.toISOString(), now);

  return { rawToken, csrfToken, expiresAt };
}

export function createAuthRouter(
  db: AppDatabase,
  cfg: AppConfig,
  requireAuth: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>
) {
  const router = Router();
  const authRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30, keyPrefix: 'auth' });

  router.post('/register', authRateLimit, (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      res.status(409).json({ error: 'Já existe uma conta cadastrada com este e-mail.' });
      return;
    }

    const userId = randomId();
    const now = new Date().toISOString();
    const timezone = parsed.data.timezone || cfg.DEFAULT_TIMEZONE;

    db.prepare(
      `INSERT INTO users (
        id, name, email, password_hash, timezone,
        auto_confirm_low_risk, low_risk_limit_cents, message_retention_days,
        hide_balances_by_default, onboarding_completed, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 0, 50000, ?, 0, 0, ?, ?)`
    ).run(
      userId,
      parsed.data.name,
      email,
      hashPassword(parsed.data.password),
      timezone,
      cfg.DEFAULT_MESSAGE_RETENTION_DAYS,
      now,
      now
    );

    seedDefaultCategoriesForUser(db, userId);

    const session = createSessionForUser(db, cfg, userId, req.headers['user-agent']);
    writeAuditLog(db, {
      userId,
      action: 'USER_REGISTERED',
      entityType: 'user',
      entityId: userId,
      ipHash: req.ip ? sha256Hex(req.ip).slice(0, 16) : null,
    });

    res.cookie(SESSION_COOKIE_NAME, session.rawToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: cfg.COOKIE_SECURE,
      expires: session.expiresAt,
      path: '/',
    });

    res.status(201).json({
      user: getUserProfile(db, userId),
      csrfToken: session.csrfToken,
    });
  });

  router.post('/login', authRateLimit, (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Informe e-mail e senha válidos.' });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const user = db
      .prepare('SELECT id, password_hash FROM users WHERE email = ?')
      .get(email) as { id: string; password_hash: string } | undefined;

    if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
      res.status(401).json({ error: 'E-mail ou senha incorretos.' });
      return;
    }

    const session = createSessionForUser(db, cfg, user.id, req.headers['user-agent']);
    writeAuditLog(db, {
      userId: user.id,
      action: 'USER_LOGIN',
      entityType: 'session',
      ipHash: req.ip ? sha256Hex(req.ip).slice(0, 16) : null,
    });

    res.cookie(SESSION_COOKIE_NAME, session.rawToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: cfg.COOKIE_SECURE,
      expires: session.expiresAt,
      path: '/',
    });

    res.json({
      user: getUserProfile(db, user.id),
      csrfToken: session.csrfToken,
    });
  });

  router.post('/logout', requireAuth, (req, res) => {
    db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').run(req.auth!.sessionId, req.auth!.userId);
    writeAuditLog(db, {
      userId: req.auth!.userId,
      action: 'USER_LOGOUT',
      entityType: 'session',
      entityId: req.auth!.sessionId,
    });
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: 'lax',
      secure: cfg.COOKIE_SECURE,
      path: '/',
    });
    res.json({ ok: true });
  });

  router.post('/recovery/request', authRateLimit, (req, res) => {
    const parsed = recoveryRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Informe um e-mail válido.' });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const user = db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string } | undefined;

    let devResetToken: string | undefined;
    if (user) {
      const token = randomToken(24);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      db.prepare(
        `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(randomId(), user.id, sha256Hex(token), expiresAt, new Date().toISOString());

      writeAuditLog(db, {
        userId: user.id,
        action: 'PASSWORD_RECOVERY_REQUESTED',
        entityType: 'user',
        entityId: user.id,
      });

      if (cfg.NODE_ENV !== 'production') {
        devResetToken = token;
      }
    }

    // Always return generic message to avoid account enumeration
    res.json({
      message:
        'Se existir uma conta associada a este e-mail, as instruções de recuperação foram geradas (validade de 30 minutos).',
      ...(devResetToken
        ? {
            devNotice:
              'Ambiente local sem serviço SMTP configurado: use o token abaixo apenas para teste local.',
            devResetToken,
          }
        : {}),
    });
  });

  router.post('/recovery/reset', authRateLimit, (req, res) => {
    const parsed = recoveryResetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const tokenHash = sha256Hex(parsed.data.token);
    const row = db
      .prepare(
        `SELECT id, user_id FROM password_reset_tokens
         WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`
      )
      .get(tokenHash, nowIso) as { id: string; user_id: string } | undefined;

    if (!row) {
      res.status(400).json({ error: 'Token de recuperação inválido ou expirado.' });
      return;
    }

    db.exec('BEGIN;');
    try {
      db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
        hashPassword(parsed.data.newPassword),
        nowIso,
        row.user_id
      );
      db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE id = ?').run(nowIso, row.id);
      // Invalidate all existing sessions on password reset
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.user_id);
      writeAuditLog(db, {
        userId: row.user_id,
        action: 'PASSWORD_RESET_COMPLETED',
        entityType: 'user',
        entityId: row.user_id,
      });
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    res.json({ ok: true, message: 'Senha redefinida com sucesso. Faça login com a nova senha.' });
  });

  router.get('/me', requireAuth, (req, res) => {
    const profile = getUserProfile(db, req.auth!.userId);
    if (!profile) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }
    res.json({ user: profile, csrfToken: req.auth!.csrfToken });
  });

  router.patch('/profile', requireAuth, (req, res) => {
    const parsed = profileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
      return;
    }

    const userId = req.auth!.userId;
    const current = getUserProfile(db, userId);
    if (!current) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }

    const d = parsed.data;
    db.prepare(
      `UPDATE users
       SET name = ?, timezone = ?, auto_confirm_low_risk = ?, low_risk_limit_cents = ?,
           message_retention_days = ?, hide_balances_by_default = ?, onboarding_completed = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      d.name ?? current.name,
      d.timezone ?? current.timezone,
      (d.autoConfirmLowRisk ?? current.autoConfirmLowRisk) ? 1 : 0,
      d.lowRiskLimitCents ?? current.lowRiskLimitCents,
      d.messageRetentionDays ?? current.messageRetentionDays,
      (d.hideBalancesByDefault ?? current.hideBalancesByDefault) ? 1 : 0,
      (d.onboardingCompleted ?? current.onboardingCompleted) ? 1 : 0,
      new Date().toISOString(),
      userId
    );

    writeAuditLog(db, {
      userId,
      action: 'PROFILE_UPDATED',
      entityType: 'user',
      entityId: userId,
      metadata: { fields: Object.keys(d) },
    });

    res.json({ user: getUserProfile(db, userId) });
  });

  router.post('/demo/clear', requireAuth, (req, res) => {
    clearDemoDataForUser(db, req.auth!.userId);
    res.json({ ok: true, user: getUserProfile(db, req.auth!.userId) });
  });

  // LGPD: Exportação completa dos dados do titular
  router.get('/privacy/export', requireAuth, (req, res) => {
    const userId = req.auth!.userId;
    const profile = getUserProfile(db, userId);
    const accounts = db.prepare('SELECT * FROM accounts WHERE user_id = ?').all(userId);
    const categories = db.prepare('SELECT * FROM categories WHERE user_id = ?').all(userId);
    const transactions = db.prepare('SELECT * FROM transactions WHERE user_id = ?').all(userId);
    const recurringRules = db.prepare('SELECT * FROM recurring_rules WHERE user_id = ?').all(userId);
    const budgets = db.prepare('SELECT * FROM budgets WHERE user_id = ?').all(userId);
    const savingsGoals = db.prepare('SELECT * FROM savings_goals WHERE user_id = ?').all(userId);
    const inboundMessages = db
      .prepare('SELECT id, provider, direction, processing_status, received_at, expires_at FROM inbound_messages WHERE user_id = ?')
      .all(userId);

    writeAuditLog(db, {
      userId,
      action: 'LGPD_DATA_EXPORTED',
      entityType: 'user',
      entityId: userId,
    });

    res.setHeader('Content-Disposition', 'attachment; filename="conta-clara-meus-dados.json"');
    res.json({
      exportedAt: new Date().toISOString(),
      profile,
      accounts,
      categories,
      transactions,
      recurringRules,
      budgets,
      savingsGoals,
      inboundMessagesMetadata: inboundMessages,
    });
  });

  // LGPD: Exclusão de mensagens armazenadas
  router.delete('/privacy/messages', requireAuth, (req, res) => {
    const userId = req.auth!.userId;
    db.prepare('DELETE FROM pending_confirmations WHERE user_id = ?').run(userId);
    const result = db.prepare('DELETE FROM inbound_messages WHERE user_id = ?').run(userId);
    db.prepare('UPDATE transactions SET original_text = NULL WHERE user_id = ?').run(userId);
    writeAuditLog(db, {
      userId,
      action: 'LGPD_MESSAGES_DELETED',
      entityType: 'user',
      entityId: userId,
      metadata: { deletedCount: Number(result.changes) },
    });
    res.json({ ok: true, deletedMessages: Number(result.changes) });
  });

  // LGPD: Exclusão completa da conta do titular
  router.delete('/account', requireAuth, (req, res) => {
    const userId = req.auth!.userId;
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as
      | { password_hash: string }
      | undefined;

    if (!user || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({ error: 'Confirme sua senha atual para excluir a conta.' });
      return;
    }

    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: 'lax',
      secure: cfg.COOKIE_SECURE,
      path: '/',
    });
    res.json({ ok: true });
  });

  return router;
}
