import type { BackupEntry } from '../backup/backupData';
import {
  loadProtectedSecretValue,
  loadSecretFields,
  loadPasswordHistory,
  loadTotpUri,
} from '../storage/vaultStorage';
import { SecretSummary } from '../types';
import { BULK_READ_CONCURRENCY, mapWithConcurrency } from '../utils/async';

export type BackupReadResult =
  | { ok: true; entries: BackupEntry[] }
  | { ok: false; unreadable: number };

/**
 * Reads every entry strictly (a backup the user may restore from after wiping
 * the phone must never silently miss a value). No device-auth prompt: callers
 * decide whether one is needed. All-or-nothing.
 */
export async function readEntriesForBackup(
  entries: SecretSummary[],
  onError?: (error: unknown) => void,
): Promise<BackupReadResult> {
  const loaded = await mapWithConcurrency(
    entries,
    BULK_READ_CONCURRENCY,
    async (entry): Promise<BackupEntry | null | 'skip'> => {
      try {
        const [secret, secretFields, totp, history] = await Promise.all([
          loadProtectedSecretValue(entry.id, { strict: true }),
          loadSecretFields(entry.id, { strict: true }),
          loadTotpUri(entry.id, { strict: true }),
          loadPasswordHistory(entry.id, { strict: true }),
        ]);
        // A passkey whose key is gone is useless, and the restore parser refuses a whole
        // file containing one: leave it out instead of making every backup unrestorable.
        if (entry.kind === 'passkey' && !secret) return 'skip';
        // No stored value is legitimate (an open Wi-Fi network).
        return { summary: entry, secret: secret ?? '', secretFields, totp, history };
      } catch (error) {
        onError?.(error);
        return null;
      }
    },
  );
  const unreadable = loaded.filter((item) => item === null).length;
  if (unreadable > 0) return { ok: false, unreadable };
  return { ok: true, entries: loaded.filter((item): item is BackupEntry => item !== 'skip') };
}
