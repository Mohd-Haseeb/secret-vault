import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { getRandomBytes } from 'expo-crypto';
import { deriveKeyPbkdf2Native } from '../../modules/vault-autofill';
import { bytesToBase64 } from '../utils/base64';

/**
 * The vault password's verifier and the wait after wrong tries (docs/VAULT_PASSWORD.md).
 * No storage and no React here. `VaultGate.kt` implements the same rules for native autofill:
 * keep the iteration count, the hash and `penaltyMs` in step.
 */

export const MIN_VAULT_PASSWORD_LENGTH = 6;
export const GATE_ITERATIONS = 600_000;

export type VaultGateRecord = {
  v: 1;
  /** Base64, 16 random bytes. */
  salt: string;
  iterations: number;
  /** Base64 PBKDF2-SHA256 of the password (32 bytes). */
  hash: string;
  /** Base64 SHA-256 of the biometric token, or null while biometrics are off. */
  bio: string | null;
};

const MINUTE = 60_000;

/** How long to wait after this many wrong tries in a row before the next one counts. */
export function penaltyMs(failures: number): number {
  if (failures < 5) return 0;
  if (failures === 5) return 30_000;
  if (failures === 6) return MINUTE;
  if (failures === 7) return 5 * MINUTE;
  return 15 * MINUTE;
}

export function parseGateRecord(raw: string): VaultGateRecord | null {
  try {
    const value = JSON.parse(raw) as Partial<VaultGateRecord> | null;
    if (
      !value ||
      value.v !== 1 ||
      typeof value.salt !== 'string' ||
      value.salt.length < 16 ||
      typeof value.hash !== 'string' ||
      value.hash.length !== 44 ||
      typeof value.iterations !== 'number' ||
      !Number.isInteger(value.iterations) ||
      value.iterations < 1 ||
      (value.bio !== null && typeof value.bio !== 'string')
    ) {
      return null;
    }
    return { v: 1, salt: value.salt, iterations: value.iterations, hash: value.hash, bio: value.bio };
  } catch {
    return null;
  }
}

function decodeBase64(value: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = value.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0;
  let acc = 0;
  let o = 0;
  for (const char of clean) {
    acc = (acc << 6) | alphabet.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 255;
      acc &= (1 << bits) - 1;
    }
  }
  return out;
}

/** Same password whatever keyboard typed it (composed vs. decomposed accents). */
function normalizePassword(password: string): string {
  return password.normalize('NFKC');
}

async function derive(password: string, saltBase64: string, iterations: number): Promise<string> {
  const normalized = normalizePassword(password);
  const native = await deriveKeyPbkdf2Native(normalized, saltBase64, iterations);
  if (native) return native;
  const key = await pbkdf2Async(
    sha256,
    new TextEncoder().encode(normalized),
    decodeBase64(saltBase64),
    { c: iterations, dkLen: 32 },
  );
  return bytesToBase64(key);
}

/** Compares equal-length strings without stopping at the first difference. */
export function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function createGateRecord(
  password: string,
  bio: string | null,
  iterations: number = GATE_ITERATIONS,
): Promise<VaultGateRecord> {
  const salt = bytesToBase64(getRandomBytes(16));
  return { v: 1, salt, iterations, hash: await derive(password, salt, iterations), bio };
}

export async function verifyGatePassword(
  record: VaultGateRecord,
  password: string,
): Promise<boolean> {
  return sameText(await derive(password, record.salt, record.iterations), record.hash);
}

export function createBiometricToken(): string {
  return bytesToBase64(getRandomBytes(32));
}

/** What the record keeps of the token: enough to recognise it, not to forge it. */
export function hashBiometricToken(token: string): string {
  return bytesToBase64(sha256(new TextEncoder().encode(token)));
}
