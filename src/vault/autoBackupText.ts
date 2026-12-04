import { AutoBackupStatus, StatusMessage } from '../types';
import type { AutoBackupRunResult } from './autoBackupController';
import { formatRelativeTime } from './vaultHelpers';

/** "Last backup 2 hr ago" / "Nothing to back up yet" / "No backup yet". */
export function lastBackupText(status: AutoBackupStatus, nowMs: number = Date.now()): string {
  if (status.lastSuccessAt) {
    return `Last backup ${formatRelativeTime(status.lastSuccessAt, nowMs)}`;
  }
  // Tried, nothing failed, nothing pending: the vault was empty, so no file was written.
  if (status.lastAttemptAt && !status.lastError && !status.dirty) return 'Nothing to back up yet';
  return 'No backup yet';
}

/** One-line summary for rows: "On · Last backup 2 hr ago · Documents", "Off", "Failed: ...". */
export function autoBackupSummary(status: AutoBackupStatus, nowMs: number = Date.now()): string {
  if (!status.enabled) return 'Off';
  if (!status.configured) return 'Setup not finished';
  if (status.lastError) return `Backup failed: ${status.lastError}`;
  return ['On', lastBackupText(status, nowMs), status.folderLabel].filter(Boolean).join(' · ');
}

/**
 * Toast for a manual "Back up now". `skipped` means the vault is empty: no file
 * was written, so it must not claim a backup was saved. Null when there is
 * nothing to say (a failure without a recorded reason, e.g. while locked).
 */
export function autoBackupRunMessage(
  result: AutoBackupRunResult,
  lastError: string | null,
): StatusMessage | null {
  if (result === 'saved') return { tone: 'success', text: 'Backup saved.' };
  if (result === 'skipped') {
    return { tone: 'info', text: 'Nothing to back up yet. Backups start with your first entry.' };
  }
  return lastError ? { tone: 'error', text: `Backup failed: ${lastError}.` } : null;
}
