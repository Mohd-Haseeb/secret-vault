import { base64ByteLength, openSealedAttachment } from './attachmentCrypto';
import {
  BackupError,
  type BackupErrorCode,
  type BackupFile,
  base64ToBytes,
  deriveBackupKey,
  openBackup,
  sealedAttachment,
} from './backupCrypto';
import { type BackupPayload, parseBackupPayload } from './backupData';

/** Compares without exiting early on the first differing byte. */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Does `password` produce the key stored for automatic backups? Re-derives with
 * the stored salt and iterations. The password is never kept; derived bytes are wiped.
 */
export async function checkBackupPassword(
  password: string,
  record: { key: string; salt: string; iterations: number },
): Promise<boolean> {
  const stored = base64ToBytes(record.key);
  const derived = await deriveBackupKey(password, base64ToBytes(record.salt), record.iterations);
  try {
    return constantTimeEqual(derived, stored);
  } finally {
    derived.fill(0);
    stored.fill(0);
  }
}

export type BackupVerifyResult =
  | {
      ok: true;
      entryCount: number;
      exportedAt: string;
      version?: number;
      kdf?: string;
      /** Attached files in the backup, all of which opened; absent when there are none. */
      fileCount?: number;
    }
  | {
      ok: false;
      reason: BackupErrorCode | 'damaged';
      /** `damaged` because this many attached files are missing or don't open. */
      damagedFiles?: number;
      /** `damaged` because this many entries can't be used. */
      damagedEntries?: number;
    };

/** Opens every attached file, one at a time, keeping none of them. */
async function checkAttachments(file: BackupFile, payload: BackupPayload) {
  let count = 0;
  let damaged = 0;
  for (const entry of payload.entries) {
    for (const item of entry.attachments ?? []) {
      count += 1;
      try {
        const sealed = sealedAttachment(file, item.id);
        if (sealed === undefined) throw new Error('missing');
        const plain = await openSealedAttachment(item.id, item.key, sealed);
        if (base64ByteLength(plain) !== item.size) throw new Error('wrong size');
      } catch {
        damaged += 1;
      }
    }
  }
  return { count, damaged };
}

/**
 * Decrypts a backup file's text in memory and reports what it holds. Nothing
 * is imported and the decrypted text goes out of scope when this returns.
 */
export async function verifyBackupText(
  text: string,
  password: string,
): Promise<BackupVerifyResult> {
  let file: BackupFile;
  let plaintext: string;
  try {
    ({ file, plaintext } = await openBackup(text, password));
  } catch (error) {
    if (error instanceof BackupError) return { ok: false, reason: error.code };
    return { ok: false, reason: 'invalid-format' };
  }
  const payload = parseBackupPayload(plaintext);
  if (!payload) return { ok: false, reason: 'damaged' };
  const { count, damaged } = await checkAttachments(file, payload);
  const { damagedEntries } = payload;
  if (damaged > 0 || damagedEntries) {
    return {
      ok: false,
      reason: 'damaged',
      ...(damaged > 0 ? { damagedFiles: damaged } : {}),
      ...(damagedEntries ? { damagedEntries } : {}),
    };
  }
  return {
    ok: true,
    entryCount: payload.entries.length,
    exportedAt: payload.exportedAt,
    version: file.version,
    kdf: file.kdf.name,
    ...(count > 0 ? { fileCount: count } : {}),
  };
}
