import type { Request, Response, NextFunction } from 'express';
import type { AppDatabase } from '../db/database.js';
import type { AppConfig } from '../config.js';
import { sha256Hex } from '../security/crypto.js';

export const SESSION_COOKIE_NAME = 'cc_session';

export interface AuthContext {
  userId: string;
  sessionId: string;
  csrfToken: string;
  email: string;
  name: string;
  timezone: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
      rawBody?: Buffer;
    }
  }
}

export function createAuthMiddleware(db: AppDatabase, cfg: AppConfig) {
  return (req: Request, res: Response, next: NextFunction) => {
    const rawToken = req.cookies?.[SESSION_COOKIE_NAME];
    if (!rawToken || typeof rawToken !== 'string') {
      res.status(401).json({ error: 'Sessão não autenticada. Faça login para continuar.' });
      return;
    }

    const tokenHash = sha256Hex(rawToken);
    const nowIso = new Date().toISOString();

    const row = db
      .prepare(
        `
      SELECT s.id AS session_id, s.user_id, s.csrf_token, s.expires_at,
             u.email, u.name, u.timezone
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?
    `
      )
      .get(tokenHash, nowIso) as
      | {
          session_id: string;
          user_id: string;
          csrf_token: string;
          expires_at: string;
          email: string;
          name: string;
          timezone: string;
        }
      | undefined;

    if (!row) {
      res.clearCookie(SESSION_COOKIE_NAME, {
        httpOnly: true,
        sameSite: 'lax',
        secure: cfg.COOKIE_SECURE,
        path: '/',
      });
      res.status(401).json({ error: 'Sessão expirada ou inválida. Faça login novamente.' });
      return;
    }

    // CSRF protection on state-changing HTTP methods
    const method = req.method.toUpperCase();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const csrfHeader = req.headers['x-csrf-token'];
      if (typeof csrfHeader !== 'string' || csrfHeader !== row.csrf_token) {
        res.status(403).json({ error: 'Token CSRF inválido ou ausente.' });
        return;
      }

      const origin = req.headers.origin;
      if (origin && cfg.CORS_ORIGIN && origin !== cfg.CORS_ORIGIN && cfg.NODE_ENV === 'production') {
        res.status(403).json({ error: 'Origem da requisição não autorizada.' });
        return;
      }
    }

    req.auth = {
      userId: row.user_id,
      sessionId: row.session_id,
      csrfToken: row.csrf_token,
      email: row.email,
      name: row.name,
      timezone: row.timezone,
    };

    next();
  };
}
