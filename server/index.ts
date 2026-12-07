import { config } from './config.js';
import { createDatabase } from './db/database.js';
import { createApp } from './app.js';
import { logger } from './security/logger.js';

const db = createDatabase(config.DATABASE_PATH);

// Periodic cleanup of expired sessions and expired messages (LGPD retention)
function runRetentionCleanup() {
  const nowIso = new Date().toISOString();
  try {
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
    db.prepare('DELETE FROM password_reset_tokens WHERE expires_at <= ?').run(nowIso);
    db.prepare("UPDATE pending_confirmations SET status = 'EXPIRED' WHERE status = 'OPEN' AND expires_at <= ?").run(
      nowIso
    );
    db.prepare('DELETE FROM inbound_messages WHERE expires_at IS NOT NULL AND expires_at <= ?').run(nowIso);
  } catch (err) {
    logger.warn('Retention', 'Cleanup error', { error: err instanceof Error ? err.message : 'unknown' });
  }
}

runRetentionCleanup();
setInterval(runRetentionCleanup, 60 * 60 * 1000).unref();

const app = createApp({ db, config });

app.listen(config.PORT, "0.0.0.0", () => {
  logger.info('Server', `Conta Clara API running on http://localhost:${config.PORT}`, {
    env: config.NODE_ENV,
    whatsappConfigured: Boolean(config.WAAKG_BASE_URL && config.WAAKG_API_KEY && config.WAAKG_SESSION_ID),
  });
});
