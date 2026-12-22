import { argon2idAsync } from '@noble/hashes/argon2.js';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  aesDecryptAsync,
  aesEncryptAsync,
  AESEncryptionKey,
  AESSealedData,
  getRandomBytes,
} from 'expo-crypto';
import { deriveKeyArgon2idNative, deriveKeyPbkdf2Native } from '../../modules/vault-autofill';
import { bytesToBase64 } from '../utils/base64';
import { utf8Decode } from '../utils/utf8';

/**
 * Backup file = JSON:
 * v1:
 * {
 *   format: "secret-vault-backup", version: 1,
 *   kdf:    { name: "PBKDF2-SHA256", iterations, salt: <b64 16 bytes> },
 *   cipher: { name: "AES-256-GCM", iv: <b64 12 bytes>, tag: <b64 16 bytes>, aad: "secret-vault-backup:v1" },
 *   data:   <b64 ciphertext, WITHOUT tag>
 * }
 * v2:
 * {
 *   format: "secret-vault-backup", version: 2,
 *   kdf:    { name: "Argon2id", t, m, p, salt: <b64 16 bytes> },
 *   cipher: { name: "AES-256-GCM", iv: <b64 12 bytes>, tag: <b64 16 bytes>, aad: "secret-vault-backup:v2" },
 *   data:   <b64 ciphertext, WITHOUT tag>
 * }
 * Decrypt anywhere: AES-256-GCM(key, iv, aad=utf8(cipher.aad), ciphertext||tag).
 *
 * A backup of entries with attached files also has `attachments: { "<id>": <b64> }` beside
 * `data`: each file as it is stored on the phone, already encrypted with its own key (the key
 * is in the encrypted payload, see attachmentCrypto.ts), so nothing is encrypted twice.
 * Optional and additive: no version bump, and readers that don't know the field ignore it.
 */
export const BACKUP_FORMAT = 'secret-vault-backup';
/**
 * Changes file (`*.svchanges`): edits made in the Chrome extension, for the app to apply.
 * Same envelope and KDF section as the backup the extension had loaded, its own format name
 * and AAD, so neither kind of file can be taken for the other.
 */
export const CHANGES_FORMAT = 'secret-vault-changes';
export const CHANGES_AAD = 'secret-vault-changes:v1';
export const CHANGES_AAD_V2 = 'secret-vault-changes:v2';
export type EnvelopeFormat = typeof BACKUP_FORMAT | typeof CHANGES_FORMAT;
export const BACKUP_VERSION = 1;
export const BACKUP_VERSION_V2 = 2;
export const BACKUP_AAD = 'secret-vault-backup:v1';
export const BACKUP_AAD_V2 = 'secret-vault-backup:v2';
export const BACKUP_KDF_NAME = 'PBKDF2-SHA256';
export const BACKUP_KDF_ARGON2ID = 'Argon2id';
export const BACKUP_CIPHER_NAME = 'AES-256-GCM';
export const DEFAULT_ITERATIONS = 600_000;
export const MIN_ITERATIONS = 100_000;
export const MAX_ITERATIONS = 5_000_000;
export const DEFAULT_ARGON2_T = 3;
export const DEFAULT_ARGON2_M = 65_536;
export const DEFAULT_ARGON2_P = 1;
export const MIN_ARGON2_T = 1;
export const MAX_ARGON2_T = 16;
export const MIN_ARGON2_M = 1024;
export const MAX_ARGON2_M = 1_048_576;
export const MIN_ARGON2_P = 1;
export const MAX_ARGON2_P = 8;
export { MIN_BACKUP_PASSWORD_LENGTH } from './constants';

export type BackupErrorCode =
  | 'invalid-format'
  /** Nothing in the file, or it stops before its end: a copy or upload that didn't finish. */
  | 'empty-file'
  | 'incomplete-file'
  /** Failed before the password was even tried; says nothing about the password. */
  | 'cannot-open'
  | 'unsupported-version'
  | 'wrong-password';

export class BackupError extends Error {
  constructor(public code: BackupErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'BackupError';
  }
}

export type Argon2Params = {
  t?: number;
  m?: number;
  p?: number;
};

export type EncryptBackupOptions = {
  kdf?: 'pbkdf2' | 'argon2id';
  iterations?: number;
  argon2?: Argon2Params;
  /** Sealed attached files by id; left out of the file when empty. */
  attachments?: SealedAttachments;
};

export type SealedAttachments = Record<string, string>;

export type BackupKdfV1 = { name: string; iterations: number; salt: string };
export type BackupKdfV2 = { name: string; t: number; m: number; p: number; salt: string };

export type BackupFileV1 = {
  format: EnvelopeFormat;
  version: 1;
  kdf: BackupKdfV1;
  cipher: { name: string; iv: string; tag: string; aad?: string };
  data: string;
  attachments?: SealedAttachments;
};

export type BackupFileV2 = {
  format: EnvelopeFormat;
  version: 2;
  kdf: BackupKdfV2;
  cipher: { name: string; iv: string; tag: string; aad?: string };
  data: string;
  attachments?: SealedAttachments;
};

export type BackupFile = BackupFileV1 | BackupFileV2;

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

/** Argon2id (v1.3) 32-byte key: native first (pure JS takes minutes on Hermes), JS fallback. Identical output. */
export async function deriveBackupKeyArgon2id(
  password: string,
  salt: Uint8Array,
  params: Argon2Params = {},
): Promise<Uint8Array> {
  const t = params.t ?? DEFAULT_ARGON2_T;
  const m = params.m ?? DEFAULT_ARGON2_M;
  const p = params.p ?? DEFAULT_ARGON2_P;
  if (
    !Number.isInteger(t) ||
    t < MIN_ARGON2_T ||
    t > MAX_ARGON2_T ||
    !Number.isInteger(m) ||
    m < MIN_ARGON2_M ||
    m > MAX_ARGON2_M ||
    !Number.isInteger(p) ||
    p < MIN_ARGON2_P ||
    p > MAX_ARGON2_P
  ) {
    throw new BackupError('invalid-format', 'Invalid Argon2id parameters');
  }
  const native = await deriveKeyArgon2idNative(password, bytesToBase64(salt), t, m, p);
  if (native) {
    const bytes = base64ToBytes(native);
    if (bytes.length === 32) return bytes;
  }
  return argon2idAsync(new TextEncoder().encode(password), salt, {
    t,
    m,
    p,
    dkLen: 32,
  });
}

async function sealBackupPayload(
  plaintext: string,
  keyBytes: Uint8Array,
  aad: string,
): Promise<{ iv: string; tag: string; data: string }> {
  const key = await AESEncryptionKey.import(keyBytes);
  const sealed = await aesEncryptAsync(new TextEncoder().encode(plaintext), key, {
    nonce: { length: 12 },
    tagLength: 16,
    additionalData: new TextEncoder().encode(aad),
  });
  // Not `ciphertext({ encoding: 'base64' })`: expo-crypto's native code (58.0.9, both platforms)
  // calls that option `outputFormat`, ignores `encoding` and returns bytes. JSON.stringify then
  // wrote them as an object, in a file no version could restore (see readLegacyData).
  const data: unknown = await sealed.ciphertext({ includeTag: false });
  if (!ArrayBuffer.isView(data)) throw new Error('Unexpected ciphertext type');
  return {
    iv: await sealed.iv('base64'),
    tag: await sealed.tag('base64'),
    data: bytesToBase64(data as Uint8Array),
  };
}

/**
 * Opens a backup that was just made, the way a restore would, before anyone relies on it: a
 * mistake in how it is written must fail now, not on the day it is needed. Attached files are
 * left out (each was sealed and checked when it was added).
 */
async function serializeChecked(
  file: BackupFile,
  keyBytes: Uint8Array,
  plaintext: string,
): Promise<string> {
  const { attachments: _attachments, ...core } = file;
  const opened = await openSealed(parseBackupFile(JSON.stringify(core), file.format), keyBytes);
  if (opened !== plaintext) throw new Error('The new backup does not read back the same');
  return JSON.stringify(file, null, 2);
}

/** Encrypts with an already derived key (fresh random IV) and returns the serialized v1 backup file. Does not wipe `material`. */
export async function encryptBackupWithKey(
  plaintext: string,
  material: BackupKeyMaterial,
  attachments?: SealedAttachments,
): Promise<string> {
  const { iv, tag, data } = await sealBackupPayload(plaintext, material.key, BACKUP_AAD);
  const file: BackupFileV1 = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    kdf: {
      name: BACKUP_KDF_NAME,
      iterations: material.iterations,
      salt: bytesToBase64(material.salt),
    },
    cipher: {
      name: BACKUP_CIPHER_NAME,
      iv,
      tag,
      aad: BACKUP_AAD,
    },
    data,
    ...sealedField(attachments),
  };
  return serializeChecked(file, material.key, plaintext);
}

function sealedField(attachments: SealedAttachments | undefined) {
  return attachments && Object.keys(attachments).length > 0 ? { attachments } : {};
}

/** Encrypts `plaintext` (UTF-8 string) with Argon2id + AES-256-GCM and returns a serialized v2 backup file. */
export async function encryptBackupV2(
  plaintext: string,
  password: string,
  params: Argon2Params = {},
  attachments?: SealedAttachments,
): Promise<string> {
  const t = params.t ?? DEFAULT_ARGON2_T;
  const m = params.m ?? DEFAULT_ARGON2_M;
  const p = params.p ?? DEFAULT_ARGON2_P;
  const salt = getRandomBytes(16);
  const keyBytes = await deriveBackupKeyArgon2id(password, salt, { t, m, p });
  try {
    const { iv, tag, data } = await sealBackupPayload(plaintext, keyBytes, BACKUP_AAD_V2);
    const file: BackupFileV2 = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION_V2,
      kdf: {
        name: BACKUP_KDF_ARGON2ID,
        t,
        m,
        p,
        salt: bytesToBase64(salt),
      },
      cipher: {
        name: BACKUP_CIPHER_NAME,
        iv,
        tag,
        aad: BACKUP_AAD_V2,
      },
      data,
      ...sealedField(attachments),
    };
    return await serializeChecked(file, keyBytes, plaintext);
  } finally {
    keyBytes.fill(0);
  }
}

/** Encrypts `plaintext` (UTF-8 string) and returns the serialized backup file. */
export async function encryptBackup(
  plaintext: string,
  password: string,
  iterationsOrOptions: number | EncryptBackupOptions = DEFAULT_ITERATIONS,
): Promise<string> {
  if (typeof iterationsOrOptions === 'object' && iterationsOrOptions !== null) {
    const { attachments } = iterationsOrOptions;
    if (iterationsOrOptions.kdf === 'argon2id') {
      return encryptBackupV2(plaintext, password, iterationsOrOptions.argon2, attachments);
    }
    const iterations = iterationsOrOptions.iterations ?? DEFAULT_ITERATIONS;
    const material = await createBackupKeyMaterial(password, iterations);
    try {
      return await encryptBackupWithKey(plaintext, material, attachments);
    } finally {
      material.key.fill(0);
    }
  }
  const material = await createBackupKeyMaterial(password, iterationsOrOptions);
  try {
    return await encryptBackupWithKey(plaintext, material);
  } finally {
    material.key.fill(0);
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * App versions up to December 2026 wrote `data` as {"0":12,"1":255,…} instead of base64 (see
 * sealBackupPayload). Every byte is there, so those files are read too. Null when it is neither.
 */
function readLegacyData(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const out = new Uint8Array(Object.keys(source).length);
  for (let i = 0; i < out.length; i += 1) {
    const byte = source[i];
    if (typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255) return null;
    out[i] = byte;
  }
  return out.length > 0 ? bytesToBase64(out) : null;
}

/** Text that isn't valid JSON but starts like one of our files was cut off. */
function startsLikeBackup(text: string, format: EnvelopeFormat): boolean {
  const start = text.slice(0, 200).trimStart();
  return start.startsWith('{') && start.includes(`"${format}"`);
}

/** Validates and parses the v1 or v2 envelope (no decryption). */
export function parseBackupFile(text: string, format: EnvelopeFormat = BACKUP_FORMAT): BackupFile {
  if (text.length < 200 && text.trim() === '') throw new BackupError('empty-file');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BackupError(startsLikeBackup(text, format) ? 'incomplete-file' : 'invalid-format');
  }
  const file = parsed as Record<string, unknown> | null;
  if (!file || typeof file !== 'object' || Array.isArray(file) || file.format !== format) {
    throw new BackupError('invalid-format');
  }
  if (
    typeof file.version !== 'number' ||
    !Number.isInteger(file.version) ||
    file.version < BACKUP_VERSION ||
    file.version > BACKUP_VERSION_V2
  ) {
    throw new BackupError('unsupported-version');
  }
  if (typeof file.data !== 'string') file.data = readLegacyData(file.data);

  const kdf = file.kdf as Record<string, unknown> | null | undefined;
  const cipher = file.cipher as Record<string, unknown> | null | undefined;
  if (
    !kdf ||
    typeof kdf !== 'object' ||
    !isNonEmptyString(kdf.salt) ||
    !cipher ||
    typeof cipher !== 'object' ||
    cipher.name !== BACKUP_CIPHER_NAME ||
    !isNonEmptyString(cipher.iv) ||
    !isNonEmptyString(cipher.tag) ||
    (cipher.aad !== undefined && typeof cipher.aad !== 'string') ||
    typeof file.data !== 'string'
  ) {
    throw new BackupError('invalid-format');
  }

  const salt = base64ToBytes(kdf.salt);
  if (salt.length < 8 || salt.length > 64) throw new BackupError('invalid-format');
  if (base64ToBytes(cipher.iv).length !== 12) throw new BackupError('invalid-format');
  if (base64ToBytes(cipher.tag).length !== 16) throw new BackupError('invalid-format');

  if (file.version === BACKUP_VERSION) {
    if (
      kdf.name !== BACKUP_KDF_NAME ||
      typeof kdf.iterations !== 'number' ||
      !Number.isInteger(kdf.iterations) ||
      kdf.iterations < MIN_ITERATIONS ||
      kdf.iterations > MAX_ITERATIONS
    ) {
      throw new BackupError('invalid-format');
    }
    return file as unknown as BackupFileV1;
  }

  if (
    kdf.name !== BACKUP_KDF_ARGON2ID ||
    typeof kdf.t !== 'number' ||
    !Number.isInteger(kdf.t) ||
    kdf.t < MIN_ARGON2_T ||
    kdf.t > MAX_ARGON2_T ||
    typeof kdf.m !== 'number' ||
    !Number.isInteger(kdf.m) ||
    kdf.m < MIN_ARGON2_M ||
    kdf.m > MAX_ARGON2_M ||
    typeof kdf.p !== 'number' ||
    !Number.isInteger(kdf.p) ||
    kdf.p < MIN_ARGON2_P ||
    kdf.p > MAX_ARGON2_P
  ) {
    throw new BackupError('invalid-format');
  }
  return file as unknown as BackupFileV2;
}

function defaultAad(file: BackupFile): string {
  if (file.format === CHANGES_FORMAT) {
    return file.version === BACKUP_VERSION_V2 ? CHANGES_AAD_V2 : CHANGES_AAD;
  }
  return file.version === BACKUP_VERSION_V2 ? BACKUP_AAD_V2 : BACKUP_AAD;
}

async function openSealed(file: BackupFile, keyBytes: Uint8Array): Promise<string> {
  const ivBytes = base64ToBytes(file.cipher.iv);
  const tagBytes = base64ToBytes(file.cipher.tag);
  const dataBytes = base64ToBytes(file.data);
  let key: AESEncryptionKey;
  let sealed: AESSealedData;
  try {
    key = await AESEncryptionKey.import(keyBytes);
    sealed = AESSealedData.fromParts(ivBytes, dataBytes, tagBytes);
  } catch {
    // Not reported as a wrong password: a bug here once looked like one on every restore.
    throw new BackupError('cannot-open');
  }
  try {
    const plain = await aesDecryptAsync(sealed, key, {
      additionalData: new TextEncoder().encode(file.cipher.aad ?? defaultAad(file)),
    });
    return utf8Decode(plain);
  } catch {
    throw new BackupError('wrong-password');
  }
}

/**
 * Decrypts a v1 file with an already derived key (automatic backups' stored key), but only
 * when the file was made with that key's salt and iterations; null otherwise (the user's
 * backup password is needed then). Throws BackupError for a damaged file.
 */
export async function decryptWithKeyMaterial(
  text: string,
  material: BackupKeyMaterial,
  format: EnvelopeFormat = BACKUP_FORMAT,
): Promise<string | null> {
  const file = parseBackupFile(text, format);
  if (file.version !== BACKUP_VERSION) return null;
  if (file.kdf.iterations !== material.iterations) return null;
  if (file.kdf.salt !== bytesToBase64(material.salt)) return null;
  return openSealed(file, material.key);
}

/** Decrypts a serialized v1 or v2 backup (or, with `format`, changes file). Throws BackupError. */
export async function decryptBackup(
  text: string,
  password: string,
  format: EnvelopeFormat = BACKUP_FORMAT,
): Promise<string> {
  return (await openBackup(text, password, format)).plaintext;
}

/** Like decryptBackup, and also returns the parsed envelope (its sealed attachments). */
export async function openBackup(
  text: string,
  password: string,
  format: EnvelopeFormat = BACKUP_FORMAT,
): Promise<{ plaintext: string; file: BackupFile }> {
  const file = parseBackupFile(text, format);
  const saltBytes = base64ToBytes(file.kdf.salt);
  // expo-crypto's native fromParts takes the tag only as bytes or a length (Android
  // `Either<ByteArray, Int>`, iOS `Either<Data, Int>`), despite typings that allow a base64
  // string: a string tag fails conversion, which used to surface as 'wrong-password' on every
  // restore. Decode all three parts here (before the slow KDF, so a damaged file says so).
  base64ToBytes(file.cipher.iv);
  base64ToBytes(file.cipher.tag);
  base64ToBytes(file.data);
  const keyBytes =
    file.version === BACKUP_VERSION_V2
      ? await deriveBackupKeyArgon2id(password, saltBytes, {
          t: file.kdf.t,
          m: file.kdf.m,
          p: file.kdf.p,
        })
      : await deriveBackupKey(password, saltBytes, file.kdf.iterations);
  try {
    return { plaintext: await openSealed(file, keyBytes), file };
  } finally {
    keyBytes.fill(0);
  }
}

/** The sealed text of one attached file in a parsed backup, if it is there. */
export function sealedAttachment(file: BackupFile, id: string): string | undefined {
  const all = file.attachments as unknown;
  if (!all || typeof all !== 'object' || !Object.prototype.hasOwnProperty.call(all, id)) {
    return undefined;
  }
  const value = (all as Record<string, unknown>)[id];
  return typeof value === 'string' ? value : undefined;
}
