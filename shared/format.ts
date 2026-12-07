import { BRAND } from './brand.js';

export function formatBRL(cents: number, hidden = false): string {
  if (hidden) return 'R$ •••••';
  return new Intl.NumberFormat(BRAND.locale, {
    style: 'currency',
    currency: BRAND.currency,
  }).format(cents / 100);
}

export function parseCurrencyToCents(input: string | number): number | null {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    return Math.round(input * 100);
  }
  const cleaned = input
    .trim()
    .replace(/^R\$\s*/i, '')
    .replace(/\s+/g, '');

  if (!cleaned) return null;

  // Brazilian format: 1.234,56 or 89,90
  if (cleaned.includes(',')) {
    const normalized = cleaned.replace(/\./g, '').replace(',', '.');
    const num = Number(normalized);
    if (!Number.isFinite(num) || num < 0) return null;
    return Math.round(num * 100);
  }

  // Dot-thousands without decimals like 3.500
  if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    const num = Number(cleaned.replace(/\./g, ''));
    if (!Number.isFinite(num) || num < 0) return null;
    return Math.round(num * 100);
  }

  // Standard decimal or integer: 200 or 89.90
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

export function formatDateBR(isoDate: string): string {
  if (!isoDate) return '-';
  const parts = isoDate.slice(0, 10).split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export function formatDateTimeBR(isoDateTime: string, timezone: string = BRAND.defaultTimezone): string {
  try {
    return new Intl.DateTimeFormat(BRAND.locale, {
      dateStyle: 'short',
      timeStyle: 'short',
      timeZone: timezone,
    }).format(new Date(isoDateTime));
  } catch {
    return isoDateTime;
  }
}

export function getTodayInTimezone(timezone: string = BRAND.defaultTimezone, now = new Date()): string {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return formatter.format(now); // YYYY-MM-DD
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function getCurrentMonthInTimezone(timezone: string = BRAND.defaultTimezone, now = new Date()): string {
  return getTodayInTimezone(timezone, now).slice(0, 7);
}

export function shiftDateDays(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function shiftMonth(yearMonth: string, deltaMonths: number): string {
  const [y, m] = yearMonth.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  return dt.toISOString().slice(0, 7);
}

export function formatMonthLabel(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, 15));
  const raw = new Intl.DateTimeFormat(BRAND.locale, {
    month: 'short',
    year: '2-digit',
    timeZone: 'UTC',
  }).format(dt);
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}
