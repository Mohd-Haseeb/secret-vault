/**
 * Password strength and the offline common-password check. Ports of the app's
 * src/vault/commonPasswords.ts and estimatePasswordStrength (src/vault/vaultHelpers.ts);
 * data/commonPasswords.ts is the app's generated file, copied unchanged. Keep them in step.
 *
 * Not a live breach check: nothing is sent anywhere, and a password missing from the list
 * may still have leaked.
 */
import { COMMON_PASSWORDS_GCS } from './data/commonPasswords';

type Gcs = {
  count: number;
  modulus: number;
  p: number;
  block: number;
  blockBits: number[];
  blockBases: number[];
  base64: string;
};

/** Must match the app's scripts/generate-common-passwords.js. */
export function cyrb53(str: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
let sextets: Uint8Array | null = null;

function sextetTable(): Uint8Array {
  if (sextets) return sextets;
  const table = new Uint8Array(128);
  for (let i = 0; i < B64.length; i += 1) table[B64.charCodeAt(i)] = i;
  sextets = table;
  return table;
}

function contains(gcs: Gcs, target: number): boolean {
  const { blockBases, blockBits, block, base64, p, count } = gcs;
  let lo = 0;
  let hi = blockBases.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((blockBases[mid] ?? 0) < target) lo = mid;
    else hi = mid - 1;
  }
  const table = sextetTable();
  const bitAt = (i: number) => ((table[base64.charCodeAt((i / 6) | 0)] ?? 0) >> (5 - (i % 6))) & 1;
  const unit = 2 ** p;
  let bit = blockBits[lo] ?? 0;
  let prev = blockBases[lo] ?? 0;
  const end = Math.min(count, (lo + 1) * block);
  for (let i = lo * block; i < end; i += 1) {
    let q = 0;
    while (bitAt(bit)) {
      q += 1;
      bit += 1;
    }
    bit += 1; // the terminating 0
    let r = 0;
    for (let k = 0; k < p; k += 1) {
      r = r * 2 + bitAt(bit);
      bit += 1;
    }
    prev += q * unit + r;
    if (prev === target) return true;
    if (prev > target) return false;
  }
  return false;
}

/** True when the password (case-insensitively) is in the bundled common-password list. */
export function isCommonPassword(password: string): boolean {
  if (!password || password.length > 64) return false;
  const gcs = COMMON_PASSWORDS_GCS as Gcs;
  return contains(gcs, cyrb53(password.toLowerCase()) % (gcs.modulus * 2 ** gcs.p));
}

export const STRENGTH_LABELS = ['Very weak', 'Weak', 'Fair', 'Strong', 'Very strong'] as const;
export type StrengthScore = 0 | 1 | 2 | 3 | 4;

export function estimatePasswordStrength(password: string): { score: StrengthScore; label: string; hint?: string } {
  if (!password) return { score: 0, label: STRENGTH_LABELS[0] };
  if (isCommonPassword(password)) {
    return { score: 0, label: STRENGTH_LABELS[0], hint: 'Found in lists of leaked passwords' };
  }
  let pool = 0;
  if (/[a-z]/.test(password)) pool += 26;
  if (/[A-Z]/.test(password)) pool += 26;
  if (/[0-9]/.test(password)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(password)) pool += 32;
  const unique = new Set(password).size;
  const effectiveLength = unique + (password.length - unique) * 0.25;
  const bits = effectiveLength * Math.log2(Math.max(pool, 2));
  let score: StrengthScore;
  if (bits < 28) score = 0;
  else if (bits < 40) score = 1;
  else if (bits < 60) score = 2;
  else if (bits < 80) score = 3;
  else score = 4;
  if (password.length < 8 && score > 1) score = 1;
  return { score, label: STRENGTH_LABELS[score] };
}
