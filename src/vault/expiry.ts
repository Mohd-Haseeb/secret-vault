import type { SecretSummary } from '../types';
import { resolveEntryKind } from './templates';

/**
 * Expiry dates of payment cards (`MM/YY`) and ID documents (`YYYY-MM-DD`). Pure and
 * metadata-only: reminders and the UI read them without touching a secret value.
 */

export type CalendarDay = { year: number; month: number; day: number };

const MIN_YEAR = 1900;
const MAX_YEAR = 2200;

/** `YYYY-MM-DD` naming a day that exists (no "31 February" rolling over), else null. */
export function parseIsoDay(raw: string | undefined): CalendarDay | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec((raw ?? '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12 || day < 1) return null;
  // Day 0 of the next month is the last day of this one.
  if (day > new Date(year, month, 0).getDate()) return null;
  return { year, month, day };
}

/** `MM/YY` or `MM/YYYY`: the last instant of that month, local time. */
function cardExpiryMs(raw: string): number | null {
  const match = /^(\d{1,2})\s*[/-]\s*(\d{2}|\d{4})$/.exec(raw.trim());
  if (!match) return null;
  const month = Number(match[1]);
  if (month < 1 || month > 12) return null;
  const year = match[2].length === 2 ? 2000 + Number(match[2]) : Number(match[2]);
  if (year < MIN_YEAR || year > MAX_YEAR) return null;
  return new Date(year, month, 0, 23, 59, 59, 999).getTime();
}

/**
 * When the card or ID document stops being valid (local time, end of its last day), or null
 * when the entry is another kind, has no expiry, or the text isn't a date we understand.
 */
export function entryExpiryMs(
  entry: Pick<SecretSummary, 'kind' | 'fields' | 'username' | 'websites'>,
): number | null {
  const kind = resolveEntryKind(entry);
  if (kind !== 'card' && kind !== 'identity') return null;
  const raw = entry.fields?.find((field) => field.key === 'expiry')?.value;
  if (!raw) return null;
  if (kind === 'card') return cardExpiryMs(raw);
  const day = parseIsoDay(raw);
  return day ? new Date(day.year, day.month - 1, day.day, 23, 59, 59, 999).getTime() : null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "3 Dec 2031" for a `YYYY-MM-DD` value; anything else is shown as typed. */
export function formatIsoDay(raw: string): string {
  const day = parseIsoDay(raw);
  return day ? `${day.day} ${MONTHS[day.month - 1]} ${day.year}` : raw;
}
