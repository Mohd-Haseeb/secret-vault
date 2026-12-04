import {
  BackupError,
  type BackupFile,
  base64ToBytes,
  decryptBackup,
  deriveBackupKey,
  parseBackupFile,
} from './backupCrypto';
import { parseBackupPayload } from './backupData';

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
  | { ok: true; entryCount: number; exportedAt: string; version?: number; kdf?: string }
  | { ok: false; reason: 'wrong-password' | 'invalid-format' | 'unsupported-version' | 'damaged' };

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
    file = parseBackupFile(text);
    plaintext = await decryptBackup(text, password);
  } catch (error) {
    if (error instanceof BackupError) return { ok: false, reason: error.code };
    return { ok: false, reason: 'invalid-format' };
  }
  const payload = parseBackupPayload(plaintext);
  if (!payload) return { ok: false, reason: 'damaged' };
  return {
    ok: true,
    entryCount: payload.entries.length,
    exportedAt: payload.exportedAt,
    version: file.version,
    kdf: file.kdf.name,
  };
}
