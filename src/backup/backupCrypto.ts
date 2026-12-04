import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  aesDecryptAsync,
  aesEncryptAsync,
  AESEncryptionKey,
  AESSealedData,
  getRandomBytes,
} from 'expo-crypto';
import { deriveKeyPbkdf2Native } from '../../modules/vault-autofill';
import { bytesToBase64 } from '../utils/base64';

/**
 * Backup file = JSON:
 * {
 *   format: "secret-vault-backup", version: 1,
 *   kdf:    { name: "PBKDF2-SHA256", iterations, salt: <b64 16 bytes> },
 *   cipher: { name: "AES-256-GCM", iv: <b64 12 bytes>, tag: <b64 16 bytes>, aad: "secret-vault-backup:v1" },
 *   data:   <b64 ciphertext, WITHOUT tag>
 * }
 * key = PBKDF2-HMAC-SHA256(utf8(password), salt, iterations, 32 bytes).
 * Decrypt anywhere: AES-256-GCM(key, iv, aad=utf8(cipher.aad), ciphertext||tag).
 */
export const BACKUP_FORMAT = 'secret-vault-backup';
export const BACKUP_VERSION = 1;
export const BACKUP_AAD = 'secret-vault-backup:v1';
export const BACKUP_KDF_NAME = 'PBKDF2-SHA256';
export const BACKUP_CIPHER_NAME = 'AES-256-GCM';
export const DEFAULT_ITERATIONS = 600_000;
export const MIN_ITERATIONS = 100_000;
export const MAX_ITERATIONS = 5_000_000;
export { MIN_BACKUP_PASSWORD_LENGTH } from './constants';

export type BackupErrorCode =
  | 'invalid-format'
  | 'unsupported-version'
  | 'wrong-password';

export class BackupError extends Error {
  constructor(public code: BackupErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'BackupError';
  }
}

export type BackupFile = {
  format: typeof BACKUP_FORMAT;
  version: number;
  kdf: { name: string; iterations: number; salt: string };
  cipher: { name: string; iv: string; tag: string; aad?: string };
  data: string;
};

export { bytesToBase64 };

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function base64ToBytes(input: string): Uint8Array {
  const clean = input.replace(/\s+/g, '');
  if (clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    throw new BackupError('invalid-format', 'Invalid base64');
  }
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((clean.length / 4) * 3 - padding);
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    let n = 0;
    for (let j = 0; j < 4; j += 1) {
      const c = clean[i + j];
      n = (n << 6) | (c === '=' ? 0 : B64.indexOf(c));
    }
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/** PBKDF2-HMAC-SHA256 32-byte key: native first, pure-JS fallback. Identical output. */
export async function deriveBackupKey(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const native = await deriveKeyPbkdf2Native(password, bytesToBase64(salt), iterations);
  if (native) {
    const bytes = base64ToBytes(native);
    if (bytes.length === 32) return bytes;
  }
  return pbkdf2Async(sha256, new TextEncoder().encode(password), salt, {
    c: iterations,
    dkLen: 32,
  });
}

/**
 * A key derived once from a backup password (automatic backups store this, never
 * the password). Re-using one salt with a fresh random IV per file is safe for
 * AES-GCM, and every file is still a plain v1 backup the normal restore opens
 * with the password.
 */
export type BackupKeyMaterial = { key: Uint8Array; salt: Uint8Array; iterations: number };

export async function createBackupKeyMaterial(
  password: string,
  iterations: number = DEFAULT_ITERATIONS,
): Promise<BackupKeyMaterial> {
  const salt = getRandomBytes(16);
  const key = await deriveBackupKey(password, salt, iterations);
  return { key, salt, iterations };
}

/** Encrypts with an already derived key (fresh random IV) and returns the serialized v1 backup file. Does not wipe `material`. */
export async function encryptBackupWithKey(
  plaintext: string,
  material: BackupKeyMaterial,
): Promise<string> {
  const key = await AESEncryptionKey.import(material.key);
  const sealed = await aesEncryptAsync(new TextEncoder().encode(plaintext), key, {
    nonce: { length: 12 },
    tagLength: 16,
    additionalData: new TextEncoder().encode(BACKUP_AAD),
  });
  const file: BackupFile = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    kdf: {
      name: BACKUP_KDF_NAME,
      iterations: material.iterations,
      salt: bytesToBase64(material.salt),
    },
    cipher: {
      name: BACKUP_CIPHER_NAME,
      iv: await sealed.iv('base64'),
      tag: await sealed.tag('base64'),
      aad: BACKUP_AAD,
    },
    data: await sealed.ciphertext({ includeTag: false, encoding: 'base64' }),
  };
  return JSON.stringify(file, null, 2);
}

/** Encrypts `plaintext` (UTF-8 string) and returns the serialized backup file. */
export async function encryptBackup(
  plaintext: string,
  password: string,
  iterations: number = DEFAULT_ITERATIONS,
): Promise<string> {
  const material = await createBackupKeyMaterial(password, iterations);
  try {
    return await encryptBackupWithKey(plaintext, material);
  } finally {
    material.key.fill(0);
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** Validates and parses the envelope (no decryption). */
export function parseBackupFile(text: string): BackupFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BackupError('invalid-format');
  }
  const file = parsed as Partial<BackupFile> | null;
  if (!file || typeof file !== 'object' || file.format !== BACKUP_FORMAT) {
    throw new BackupError('invalid-format');
  }
  if (file.version !== BACKUP_VERSION) {
    throw new BackupError('unsupported-version');
  }
  const { kdf, cipher } = file;
  if (
    !kdf ||
    kdf.name !== BACKUP_KDF_NAME ||
    !Number.isInteger(kdf.iterations) ||
    kdf.iterations < MIN_ITERATIONS ||
    kdf.iterations > MAX_ITERATIONS ||
    !isNonEmptyString(kdf.salt) ||
    !cipher ||
    cipher.name !== BACKUP_CIPHER_NAME ||
    !isNonEmptyString(cipher.iv) ||
    !isNonEmptyString(cipher.tag) ||
    typeof file.data !== 'string'
  ) {
    throw new BackupError('invalid-format');
  }
  const salt = base64ToBytes(kdf.salt);
  if (salt.length < 8 || salt.length > 64) throw new BackupError('invalid-format');
  if (base64ToBytes(cipher.iv).length !== 12) throw new BackupError('invalid-format');
  if (base64ToBytes(cipher.tag).length !== 16) throw new BackupError('invalid-format');
  return file as BackupFile;
}

/** Decrypts a serialized backup. Throws BackupError. */
export async function decryptBackup(
  text: string,
  password: string,
): Promise<string> {
  const file = parseBackupFile(text);
  const keyBytes = await deriveBackupKey(
    password,
    base64ToBytes(file.kdf.salt),
    file.kdf.iterations,
  );
  try {
    const key = await AESEncryptionKey.import(keyBytes);
    const sealed = AESSealedData.fromParts(file.cipher.iv, file.data, file.cipher.tag);
    const plain = await aesDecryptAsync(sealed, key, {
      additionalData: new TextEncoder().encode(file.cipher.aad ?? BACKUP_AAD),
    });
    return new TextDecoder().decode(plain);
  } catch {
    throw new BackupError('wrong-password');
  } finally {
    keyBytes.fill(0);
  }
}
