import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import type { AppDatabase } from './db/database.js';
import type { AppConfig } from './config.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { createRateLimiter } from './middleware/rateLimit.js';
import { createAuthRouter } from './routes/auth.js';
import { createFinanceRouter } from './routes/finance.js';
import { createWhatsAppManagementRouter, createWhatsAppWebhookRouter } from './routes/whatsapp.js';
import type { WhatsAppGatewayAdapter } from './whatsapp/adapter.js';
import { WaAkgAdapter } from './whatsapp/waAkgAdapter.js';
import { logger } from './security/logger.js';

export function createApp(options: {
  db: AppDatabase;
  config: AppConfig;
  whatsappAdapter?: WhatsAppGatewayAdapter;
}) {
  const { db, config } = options;
  const adapter = options.whatsappAdapter ?? new WaAkgAdapter(config);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: config.NODE_ENV === 'production' ? undefined : false,
      crossOriginEmbedderPolicy: false,
    })
  );

  // Strict CORS when frontend runs on a different origin in dev
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && origin === config.CORS_ORIGIN) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-CSRF-Token');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(cookieParser());

  // Preserve rawBody for HMAC webhook signature verification, with strict size limit
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    })
  );

  const apiRateLimit = createRateLimiter({ windowMs: 60 * 1000, max: 180, keyPrefix: 'api' });
  app.use('/api', apiRateLimit);

  // Public health endpoint (no sensitive data)
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'conta-clara-api', time: new Date().toISOString() });
  });

  const requireAuth = createAuthMiddleware(db, config);

  // Public webhook endpoint (authenticated via HMAC-SHA256)
  app.use('/api/webhooks/whatsapp', createWhatsAppWebhookRouter(db, config, adapter));

  // Auth & profile routes
  app.use('/api/auth', createAuthRouter(db, config, requireAuth));

  // Protected financial & WhatsApp management routes
  app.use('/api', requireAuth, createFinanceRouter(db));
  app.use('/api/whatsapp', requireAuth, createWhatsAppManagementRouter(db, adapter));

  // Serve built frontend in production if dist/ exists
  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Centralized safe error handler (never leaks stack traces to clients)
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    logger.error('Express', 'Unhandled request error', {
      error: err instanceof Error ? err.message : 'unknown',
    });
    res.status(500).json({ error: 'Ocorreu um erro interno inesperado. Tente novamente.' });
  });

  return app;
}
