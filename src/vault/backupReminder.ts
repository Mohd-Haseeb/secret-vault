import { AutoBackupStatus } from '../types';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Ask "do you still remember your backup password?" this long after it was set or last checked. */
export const PASSWORD_REMINDER_INTERVAL_MS = 90 * DAY_MS;
export const PASSWORD_REMINDER_SNOOZE_MS = 14 * DAY_MS;
/** A dirty vault whose last successful backup is older than this shows a warning. */
export const STALE_BACKUP_MS = 7 * DAY_MS;

/** Timestamps only (epoch ms, 0 = never). No secrets. */
export type ReminderTimes = { checkedAt: number; snoozedUntil: number };

/** Backups are on and set up, so there is a password worth remembering. */
export function backupPasswordInUse(status: AutoBackupStatus): boolean {
  return status.ready && status.enabled && status.configured;
}

/**
 * A missing `checkedAt` (set before this feature existed) starts the clock now
 * rather than reminding at once; the caller stores the returned value.
 */
export function reminderBaseline(times: ReminderTimes, nowMs: number): number {
  return times.checkedAt > 0 ? times.checkedAt : nowMs;
}

export function passwordReminderDue(
  status: AutoBackupStatus,
  times: ReminderTimes,
  nowMs: number = Date.now(),
): boolean {
  if (!backupPasswordInUse(status)) return false;
  if (times.checkedAt <= 0) return false;
  if (nowMs < times.snoozedUntil) return false;
  return nowMs - times.checkedAt >= PASSWORD_REMINDER_INTERVAL_MS;
}

/** Changes sat unbacked-up for over a week (the last attempt failing is shown separately). */
export function backupStale(status: AutoBackupStatus, nowMs: number = Date.now()): boolean {
  if (!backupPasswordInUse(status) || !status.dirty || !status.lastSuccessAt) return false;
  const at = Date.parse(status.lastSuccessAt);
  return Number.isFinite(at) && nowMs - at >= STALE_BACKUP_MS;
}
