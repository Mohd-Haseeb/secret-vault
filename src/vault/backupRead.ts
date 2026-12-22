import type { BackupAttachment, BackupEntry } from '../backup/backupData';
import {
  loadAttachmentKeys,
  loadProtectedSecretValue,
  loadSecretFields,
  loadPasswordHistory,
  loadTotpUri,
} from '../storage/vaultStorage';
import { SecretSummary } from '../types';
import { BULK_READ_CONCURRENCY, mapWithConcurrency } from '../utils/async';
import { loadAttachmentFilesModule } from './provider/lazyModules';

export type BackupReadResult =
  | {
      ok: true;
      entries: BackupEntry[];
      /** Sealed attached files by id; absent when no entry has one. */
      attachments?: Record<string, string>;
    }
  | {
      ok: false;
      unreadable: number;
      /** Label of the first one, for a message on screen only (never logged or stored). */
      firstUnreadable: string;
      /** At least one failure was an attached file. */
      fileFailed?: boolean;
    };

/**
 * One entry's files, still sealed, with their keys. Throws if any is missing or cut short: a
 * backup must never silently leave a file out.
 */
async function readAttachments(
  entry: SecretSummary,
  into: Record<string, string>,
): Promise<BackupAttachment[]> {
  const files = loadAttachmentFilesModule();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const crypto = require('../backup/attachmentCrypto') as typeof import('../backup/attachmentCrypto');
  const keys = await loadAttachmentKeys(entry.id, { strict: true });
  const list: BackupAttachment[] = [];
  for (const meta of entry.attachments ?? []) {
    const key = keys[meta.id];
    if (!key) throw new Error('An attachment key is missing');
    const sealed = await files.readSealedFile(meta.id);
    if (sealed.length !== crypto.sealedLength(meta.size)) {
      throw new Error('An attached file is damaged');
    }
    into[meta.id] = sealed;
    list.push({ ...meta, key });
  }
  return list;
}

/**
 * Reads every entry strictly (a backup the user may restore from after wiping
 * the phone must never silently miss a value). No device-auth prompt: callers
 * decide whether one is needed. All-or-nothing.
 */
export async function readEntriesForBackup(
  entries: SecretSummary[],
  onError?: (error: unknown) => void,
): Promise<BackupReadResult> {
  const sealed: Record<string, string> = {};
  let fileFailed = false;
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
        let attachments: BackupAttachment[] | undefined;
        if (entry.attachments?.length) {
          try {
            attachments = await readAttachments(entry, sealed);
          } catch (error) {
            fileFailed = true;
            throw error;
          }
        }
        // No stored value is legitimate (an open Wi-Fi network).
        return {
          summary: entry,
          secret: secret ?? '',
          secretFields,
          totp,
          history,
          ...(attachments ? { attachments } : {}),
        };
      } catch (error) {
        onError?.(error);
        return null;
      }
    },
  );
  const unreadable = loaded.filter((item) => item === null).length;
  if (unreadable > 0) {
    const firstUnreadable = entries[loaded.indexOf(null)].label;
    return { ok: false, unreadable, firstUnreadable, ...(fileFailed ? { fileFailed } : {}) };
  }
  return {
    ok: true,
    entries: loaded.filter((item): item is BackupEntry => item !== 'skip'),
    ...(Object.keys(sealed).length > 0 ? { attachments: sealed } : {}),
  };
}
