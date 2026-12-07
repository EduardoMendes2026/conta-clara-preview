const SENSITIVE_KEY_PATTERN = /(password|secret|token|apikey|api_key|authorization|cookie|qr|qrcode|session_key|private|message_text|content|body)/i;

function sanitizeValue(key: string, value: unknown): unknown {
  if (SENSITIVE_KEY_PATTERN.test(key)) {
    return '[REDACTED]';
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitizeValue(k, v);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 200) {
    return `${value.slice(0, 80)}…[truncated]`;
  }
  return value;
}

function formatEntry(level: string, scope: string, message: string, meta?: Record<string, unknown>) {
  const sanitized = meta
    ? Object.fromEntries(Object.entries(meta).map(([k, v]) => [k, sanitizeValue(k, v)]))
    : undefined;
  return JSON.stringify({
    ts: new Date().toISOString(),
    level,
    scope,
    message,
    ...(sanitized ? { meta: sanitized } : {}),
  });
}

export const logger = {
  info(scope: string, message: string, meta?: Record<string, unknown>) {
    if (process.env.NODE_ENV === 'test') return;
    console.log(formatEntry('INFO', scope, message, meta));
  },
  warn(scope: string, message: string, meta?: Record<string, unknown>) {
    if (process.env.NODE_ENV === 'test') return;
    console.warn(formatEntry('WARN', scope, message, meta));
  },
  error(scope: string, message: string, meta?: Record<string, unknown>) {
    if (process.env.NODE_ENV === 'test') return;
    console.error(formatEntry('ERROR', scope, message, meta));
  },
};
