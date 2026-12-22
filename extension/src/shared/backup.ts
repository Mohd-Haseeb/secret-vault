/**
 * Reads Secret Vault backup files (.svbackup). Port of the app's src/backup/backupCrypto.ts
 * (decrypt side only); the limits and checks must stay identical so a file one side accepts
 * the other accepts too.
 *
 * v1: { format: "secret-vault-backup", version: 1,
 *       kdf: { name: "PBKDF2-SHA256", iterations, salt },
 *       cipher: { name: "AES-256-GCM", iv, tag, aad: "secret-vault-backup:v1" }, data }
 * v2: same with kdf { name: "Argon2id", t, m, p, salt } and aad "secret-vault-backup:v2".
 * Decrypt: AES-256-GCM(key, iv, aad = utf8(cipher.aad), ciphertext || tag).
 *
 * PBKDF2 and AES-GCM run in WebCrypto (native). Argon2id has no WebCrypto version, so it
 * uses @noble/hashes, the same library the app falls back to (identical output).
 */
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { base64ToBytes, bytesToBase64 } from './base64';

export const BACKUP_FORMAT = 'secret-vault-backup';
/** Changes files (browser edits for the phone): same envelope, own format name and AAD. */
export const CHANGES_FILE_FORMAT = 'secret-vault-changes';
const CHANGES_AAD_V1 = 'secret-vault-changes:v1';
const CHANGES_AAD_V2 = 'secret-vault-changes:v2';
const AAD_V1 = 'secret-vault-backup:v1';
const AAD_V2 = 'secret-vault-backup:v2';
const KDF_PBKDF2 = 'PBKDF2-SHA256';
const KDF_ARGON2ID = 'Argon2id';
const CIPHER = 'AES-256-GCM';
const MIN_ITERATIONS = 100_000;
const MAX_ITERATIONS = 5_000_000;
const ARGON2 = { t: [1, 16], m: [1024, 1_048_576], p: [1, 8] } as const;

export type BackupErrorCode = 'invalid-format' | 'unsupported-version' | 'wrong-password';

export class BackupError extends Error {
  constructor(
    public code: BackupErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'BackupError';
  }
}

export type BackupKdf =
  | { name: typeof KDF_PBKDF2; iterations: number; salt: string }
  | { name: typeof KDF_ARGON2ID; t: number; m: number; p: number; salt: string };

export type EnvelopeFormat = typeof BACKUP_FORMAT | typeof CHANGES_FILE_FORMAT;

export type BackupFile = {
  format: EnvelopeFormat;
  version: 1 | 2;
  kdf: BackupKdf;
  cipher: { name: string; iv: string; tag: string; aad?: string };
  data: string;
};

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const intIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

function bytes(b64: string): Uint8Array<ArrayBuffer> {
  try {
    return base64ToBytes(b64);
  } catch {
    throw new BackupError('invalid-format');
  }
}

/**
 * App versions up to December 2026 wrote `data` as {"0":12,"1":255,…} instead of base64. Every
 * byte is there. Port of `readLegacyData` in the app's src/backup/backupCrypto.ts.
 */
function readLegacyData(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const out = new Uint8Array(Object.keys(source).length);
  for (let i = 0; i < out.length; i += 1) {
    const byte = source[i];
    if (!intIn(byte, 0, 255)) return null;
    out[i] = byte;
  }
  return out.length > 0 ? bytesToBase64(out) : null;
}

/** Validates the envelope (no decryption). Throws BackupError. */
export function parseBackupFile(text: string, format: EnvelopeFormat = BACKUP_FORMAT): BackupFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BackupError('invalid-format');
  }
  const file = parsed as Record<string, unknown> | null;
  if (!file || typeof file !== 'object' || Array.isArray(file) || file.format !== format) {
    throw new BackupError('invalid-format');
  }
  if (!intIn(file.version, 1, 2)) throw new BackupError('unsupported-version');
  if (typeof file.data !== 'string') file.data = readLegacyData(file.data);

  const kdf = file.kdf as Record<string, unknown> | null | undefined;
  const cipher = file.cipher as Record<string, unknown> | null | undefined;
  if (
    !kdf ||
    typeof kdf !== 'object' ||
    !isNonEmptyString(kdf.salt) ||
    !cipher ||
    typeof cipher !== 'object' ||
    cipher.name !== CIPHER ||
    !isNonEmptyString(cipher.iv) ||
    !isNonEmptyString(cipher.tag) ||
    (cipher.aad !== undefined && typeof cipher.aad !== 'string') ||
    typeof file.data !== 'string'
  ) {
    throw new BackupError('invalid-format');
  }
  const salt = bytes(kdf.salt);
  if (salt.length < 8 || salt.length > 64) throw new BackupError('invalid-format');
  if (bytes(cipher.iv).length !== 12) throw new BackupError('invalid-format');
  if (bytes(cipher.tag).length !== 16) throw new BackupError('invalid-format');

  if (file.version === 1) {
    if (kdf.name !== KDF_PBKDF2 || !intIn(kdf.iterations, MIN_ITERATIONS, MAX_ITERATIONS)) {
      throw new BackupError('invalid-format');
    }
  } else if (
    kdf.name !== KDF_ARGON2ID ||
    !intIn(kdf.t, ...ARGON2.t) ||
    !intIn(kdf.m, ...ARGON2.m) ||
    !intIn(kdf.p, ...ARGON2.p)
  ) {
    throw new BackupError('invalid-format');
  }
  return file as unknown as BackupFile;
}

/**
 * Identifies the key a file needs: files with the same id open with the same derived key.
 * The app's automatic backups reuse one salt, so a newer automatic backup can be opened
 * with the key already in memory, without asking for the password again.
 */
export function kdfId(file: BackupFile): string {
  const k = file.kdf;
  return k.name === KDF_PBKDF2
    ? `v1:${k.iterations}:${k.salt}`
    : `v2:${k.t}:${k.m}:${k.p}:${k.salt}`;
}

/** Derives the 32-byte AES key for `file` from the backup password. */
export async function deriveKey(file: BackupFile, password: string): Promise<Uint8Array<ArrayBuffer>> {
  const salt = bytes(file.kdf.salt);
  const pw = new TextEncoder().encode(password);
  if (file.kdf.name === KDF_PBKDF2) {
    const base = await crypto.subtle.importKey('raw', pw, 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: file.kdf.iterations },
      base,
      256,
    );
    return new Uint8Array(bits);
  }
  const { t, m, p } = file.kdf;
  const out = await argon2idAsync(pw, salt, { t, m, p, dkLen: 32 });
  pw.fill(0);
  return new Uint8Array(out);
}

/** Decrypts `file` with an already derived key. Wrong key or damaged data: 'wrong-password'. */
export async function decryptWithKey(file: BackupFile, keyBytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const iv = bytes(file.cipher.iv);
  const tag = bytes(file.cipher.tag);
  const data = bytes(file.data);
  const sealed = new Uint8Array(data.length + tag.length);
  sealed.set(data);
  sealed.set(tag, data.length);
  const aad = file.cipher.aad ?? defaultAad(file.format, file.version);
  try {
    const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad), tagLength: 128 },
      key,
      sealed,
    );
    return new TextDecoder('utf-8', { fatal: true }).decode(plain);
  } catch {
    throw new BackupError('wrong-password');
  }
}

function defaultAad(format: EnvelopeFormat, version: 1 | 2): string {
  if (format === CHANGES_FILE_FORMAT) return version === 2 ? CHANGES_AAD_V2 : CHANGES_AAD_V1;
  return version === 2 ? AAD_V2 : AAD_V1;
}

/**
 * Encrypts a changes file with the key of the backup it was made from: same KDF section
 * (so the app opens it with the same password, or with its stored automatic-backup key when
 * the salt matches), a fresh random IV, and the changes AAD.
 */
export async function encryptChangesFile(
  plaintext: string,
  keyBytes: Uint8Array<ArrayBuffer>,
  from: BackupFile,
): Promise<string> {
  const aad = defaultAad(CHANGES_FILE_FORMAT, from.version);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad), tagLength: 128 },
      key,
      new TextEncoder().encode(plaintext),
    ),
  );
  const file: BackupFile = {
    format: CHANGES_FILE_FORMAT,
    version: from.version,
    kdf: from.kdf,
    cipher: {
      name: CIPHER,
      iv: bytesToBase64(iv),
      tag: bytesToBase64(sealed.slice(sealed.length - 16)),
      aad,
    },
    data: bytesToBase64(sealed.slice(0, sealed.length - 16)),
  };
  return JSON.stringify(file, null, 2);
}

/**
 * The backup without the phone's attached files (`attachments`, megabytes of separately
 * encrypted bytes the extension never opens): chrome.storage.local only holds 10 MB. The
 * encrypted vault itself is untouched. Text without that field is returned as it is.
 */
export function withoutAttachments(text: string): string {
  if (!text.includes('"attachments"')) return text;
  try {
    const file = JSON.parse(text) as Record<string, unknown> | null;
    if (!file || typeof file !== 'object' || !('attachments' in file)) return text;
    delete file.attachments;
    return JSON.stringify(file, null, 2);
  } catch {
    return text;
  }
}

/** Parses and decrypts a backup file with its password. */
export async function decryptBackup(text: string, password: string): Promise<string> {
  const file = parseBackupFile(text);
  const key = await deriveKey(file, password);
  try {
    return await decryptWithKey(file, key);
  } finally {
    key.fill(0);
  }
}
