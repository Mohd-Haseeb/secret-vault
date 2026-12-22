/**
 * One attached file, sealed with its own random AES-256-GCM key: base64 of iv || ciphertext || tag,
 * with the attachment id as AAD so one file can't stand in for another. The same bytes are kept on
 * disk and written into backups. Everything stays base64 across the bridge: the native side reads
 * it directly, so megabytes are never converted byte by byte in JS.
 */
import {
  aesDecryptAsync,
  aesEncryptAsync,
  AESEncryptionKey,
  AESSealedData,
  getRandomBytes,
} from 'expo-crypto';
import { bytesToBase64 } from '../utils/base64';

const IV_AND_TAG_BYTES = 12 + 16;
const KEY_BYTES = 32;

const aad = (id: string) => new TextEncoder().encode(`secret-vault-attachment:v1:${id}`);

export function base64Length(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

export function base64ByteLength(text: string): number {
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  return Math.floor(text.length / 4) * 3 - padding;
}

/** Length of the sealed text for a file of `size` bytes: a truncated file shows without decrypting. */
export function sealedLength(size: number): number {
  return base64Length(size + IV_AND_TAG_BYTES);
}

async function importKey(bytes: Uint8Array) {
  try {
    return await AESEncryptionKey.import(bytes);
  } finally {
    bytes.fill(0);
  }
}

function keyFromBase64(key: string): Uint8Array {
  // 32 bytes are 44 characters, ending in one "=".
  if (!/^[A-Za-z0-9+/]{43}=$/.test(key)) throw new Error('Invalid attachment key');
  // Loaded here: backupCrypto pulls in the KDFs, which adding a file doesn't need.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { base64ToBytes } = require('./backupCrypto') as typeof import('./backupCrypto');
  return base64ToBytes(key);
}

/** Encrypts a file (as base64) under a fresh key. */
export async function sealAttachment(
  id: string,
  plainBase64: string,
): Promise<{ key: string; sealed: string }> {
  const bytes = getRandomBytes(KEY_BYTES);
  const encodedKey = bytesToBase64(bytes);
  const key = await importKey(bytes);
  const sealed = await aesEncryptAsync(plainBase64, key, {
    nonce: { length: 12 },
    tagLength: 16,
    additionalData: aad(id),
  });
  return { key: encodedKey, sealed: await sealed.combined('base64') };
}

/** The file as base64. Throws on a wrong key, another file's id or any changed byte. */
export async function openSealedAttachment(
  id: string,
  keyBase64: string,
  sealedBase64: string,
): Promise<string> {
  const key = await importKey(keyFromBase64(keyBase64));
  return aesDecryptAsync(AESSealedData.fromCombined(sealedBase64), key, {
    additionalData: aad(id),
    output: 'base64',
  }) as Promise<string>;
}
