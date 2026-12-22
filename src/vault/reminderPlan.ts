import type { SecretSummary } from '../types';
import { entryExpiryMs } from './expiry';
import { resolveEntryKind } from './templates';

/**
 * When to remind the user that something in the vault is due. Pure and metadata-only. Only the
 * times leave this file: the notification says nothing about what they are for.
 */

export const MAX_REMINDERS = 20;
/** Local time of day a reminder fires. */
export const REMINDER_HOUR = 10;

const CARD_DAYS_BEFORE = [30];
const DOCUMENT_DAYS_BEFORE = [180, 30];

/** 10:00 local on the day `daysBefore` days ahead of `ms` (calendar days, so DST is harmless). */
function morning(ms: number, daysBefore = 0): number {
  const day = new Date(ms);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - daysBefore, REMINDER_HOUR).getTime();
}

function entryTimes(entry: SecretSummary): number[] {
  const kind = resolveEntryKind(entry);
  if (kind === 'apiKey') {
    const changed = new Date(entry.passwordChangedAt ?? entry.createdAt);
    if (Number.isNaN(changed.getTime())) return [];
    changed.setFullYear(changed.getFullYear() + 1);
    return [morning(changed.getTime())];
  }
  const expiry = entryExpiryMs(entry);
  if (expiry === null) return [];
  const before = kind === 'card' ? CARD_DAYS_BEFORE : DOCUMENT_DAYS_BEFORE;
  return before.map((days) => morning(expiry, days));
}

/**
 * Future reminder times, soonest first, at most {@link MAX_REMINDERS}. Cards: 30 days before
 * expiry; ID documents: 180 and 30 days before; API keys: when the key turns a year old.
 * Reminders on the same day are one. Trashed entries are ignored.
 */
export function reminderTimes(entries: readonly SecretSummary[], nowMs: number): number[] {
  const times = new Set<number>();
  for (const entry of entries) {
    if (entry.deletedAt) continue;
    for (const time of entryTimes(entry)) {
      if (time > nowMs) times.add(time);
    }
  }
  return [...times].sort((a, b) => a - b).slice(0, MAX_REMINDERS);
}

/** Something due longer ago than this is no news. */
const DUE_WINDOW_MS = 60 * 24 * 60 * 60 * 1000;

/** Entries with a reminder after `sinceMs` that has come up by now, the earliest first. */
export function dueEntries(
  entries: readonly SecretSummary[],
  nowMs: number,
  sinceMs: number,
): SecretSummary[] {
  const from = Math.max(sinceMs, nowMs - DUE_WINDOW_MS);
  return entries
    .filter((entry) => !entry.deletedAt)
    .map((entry) => ({ entry, at: entryTimes(entry).filter((time) => time > from && time <= nowMs) }))
    .filter(({ at }) => at.length > 0)
    .sort((a, b) => Math.min(...a.at) - Math.min(...b.at))
    .map(({ entry }) => entry);
}
