import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { BRAND } from '../shared/brand.js';

function loadDotEnvIfPresent() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnvIfPresent();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  APP_PUBLIC_URL: z.string().default('http://localhost:5173'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  DATABASE_PATH: z.string().default('./data/conta-clara.db'),
  SESSION_SECRET: z.string().default('dev-only-change-in-production-min-32-chars-secret'),
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  LOG_INCLUDE_MESSAGE_CONTENT: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  DEFAULT_MESSAGE_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  DEFAULT_TIMEZONE: z.string().default(BRAND.defaultTimezone),
  WHATSAPP_PROVIDER: z.enum(['wa-akg']).default('wa-akg'),
  WAAKG_BASE_URL: z.string().optional().default(''),
  WAAKG_API_KEY: z.string().optional().default(''),
  WAAKG_SESSION_ID: z.string().optional().default(''),
  WAAKG_WEBHOOK_SECRET: z.string().optional().default(''),
  WEBHOOK_REPLAY_WINDOW_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  ALLOW_UNSIGNED_WEBHOOKS_IN_DEV: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(overrides?: Partial<Record<string, string>>): AppConfig {
  const merged = { ...process.env, ...overrides };
  const parsed = envSchema.parse(merged);

  if (parsed.NODE_ENV === 'production') {
    if (parsed.SESSION_SECRET.length < 32 || parsed.SESSION_SECRET.includes('dev-only')) {
      throw new Error('SESSION_SECRET deve ter pelo menos 32 caracteres aleatórios em produção.');
    }
    if (parsed.ALLOW_UNSIGNED_WEBHOOKS_IN_DEV) {
      throw new Error('ALLOW_UNSIGNED_WEBHOOKS_IN_DEV não pode ser habilitado em produção.');
    }
  }

  return parsed;
}

export const config = loadConfig();
