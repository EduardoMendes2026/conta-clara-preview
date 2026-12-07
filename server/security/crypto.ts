import crypto from 'node:crypto';

export function randomId(): string {
  return crypto.randomUUID();
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Verifica assinatura HMAC-SHA256 no formato do WA-AKG:
 * Header: X-Webhook-Signature: sha256=<hex>
 */
export function verifyHmacSha256Signature(rawBody: Buffer, signatureHeader: string | undefined, secret: string): boolean {
  if (!signatureHeader || !secret) return false;
  const trimmed = signatureHeader.trim();
  const providedHex = trimmed.startsWith('sha256=') ? trimmed.slice(7) : trimmed;
  if (!/^[a-f0-9]{64}$/i.test(providedHex)) return false;

  const expectedHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const providedBuf = Buffer.from(providedHex.toLowerCase(), 'hex');
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'hex');
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * Normaliza telefone brasileiro/internacional ou JID do WhatsApp para dígitos E.164 (sem '+').
 * Ex: "5511999998888@s.whatsapp.net" -> "5511999998888"
 * Ex: "(11) 99999-8888" -> "5511999998888"
 */
export function normalizePhoneE164(input: string): string | null {
  const withoutJid = input.split('@')[0].split(':')[0];
  let digits = withoutJid.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length === 10 || digits.length === 11) {
    digits = `55${digits}`;
  }
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
}

export function maskPhone(phoneE164: string | null | undefined): string | null {
  if (!phoneE164) return null;
  const digits = phoneE164.replace(/\D/g, '');
  if (digits.length < 6) return '••••';
  return `+${digits.slice(0, 2)} •••••-${digits.slice(-4)}`;
}

export function maskSessionId(sessionId: string | null | undefined): string | null {
  if (!sessionId) return null;
  if (sessionId.length <= 4) return '••••';
  return `${sessionId.slice(0, 3)}•••${sessionId.slice(-2)}`;
}

export function generateVerificationCode(): string {
  const num = crypto.randomInt(100000, 999999);
  return `CC-${num}`;
}
