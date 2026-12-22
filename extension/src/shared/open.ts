import {
  BackupError,
  decryptWithKey,
  deriveKey,
  kdfId,
  parseBackupFile,
  type BackupFile,
} from './backup';
import { parsePayload, type VaultPayload } from './vault';

export type Opened = { file: BackupFile; key: Uint8Array<ArrayBuffer>; kdfId: string; payload: VaultPayload };

/** Thrown when the file decrypts but its contents aren't a vault this version can read. */
export class PayloadError extends Error {
  code = 'invalid-payload';
  constructor() {
    super('This backup decrypted, but its contents could not be read. Update the extension and try again.');
  }
}

/** Decrypts and validates a backup file with its password. Throws BackupError / PayloadError. */
export async function openWithPassword(text: string, password: string): Promise<Opened> {
  const file = parseBackupFile(text);
  const key = await deriveKey(file, password);
  try {
    return await finish(file, key);
  } catch (error) {
    key.fill(0);
    throw error;
  }
}

/** Opens a file with an already derived key, when its KDF parameters match. */
export async function openWithKey(text: string, key: Uint8Array<ArrayBuffer>, id: string): Promise<Opened | null> {
  const file = parseBackupFile(text);
  if (kdfId(file) !== id) return null;
  return finish(file, key);
}

async function finish(file: BackupFile, key: Uint8Array<ArrayBuffer>): Promise<Opened> {
  const payload = parsePayload(await decryptWithKey(file, key));
  if (!payload) throw new PayloadError();
  return { file, key, kdfId: kdfId(file), payload };
}

/** Plain-language message for an error from opening a backup. */
export function describeOpenError(error: unknown): { message: string; code?: string } {
  if (error instanceof BackupError) {
    if (error.code === 'wrong-password') {
      return { code: error.code, message: 'Wrong backup password, or the file is damaged.' };
    }
    if (error.code === 'unsupported-version') {
      return { code: error.code, message: 'This backup is from a newer version of Secret Vault. Update the extension.' };
    }
    return { code: error.code, message: "This isn't a Secret Vault backup file (.svbackup)." };
  }
  if (error instanceof PayloadError) return { code: error.code, message: error.message };
  return { message: error instanceof Error ? error.message : 'Something went wrong.' };
}
