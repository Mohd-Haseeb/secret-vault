/**
 * Password and passphrase generators, ports of the app's generatePassword
 * (src/vault/vaultHelpers.ts) and src/vault/passphrase.ts (EFF large wordlist, CC BY 3.0 US,
 * (c) Electronic Frontier Foundation; data/effWordlist.ts is the app's generated file).
 * Randomness: crypto.getRandomValues with rejection sampling (no modulo bias).
 */
import { EFF_WORDS } from './data/effWordlist';

const CLASSES = {
  uppercase: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  lowercase: 'abcdefghijklmnopqrstuvwxyz',
  numbers: '0123456789',
  symbols: '!@#$%^&*()-_=+[]{};:,.?/~',
} as const;

/** Uniform integer in [0, max), max <= 65536. */
export function secureIndex(max: number, random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): number {
  if (!Number.isInteger(max) || max < 1 || max > 65536) throw new RangeError('max must be 1..65536');
  if (max === 1) return 0;
  const wide = max > 256;
  const range = wide ? 65536 : 256;
  const limit = Math.floor(range / max) * max;
  for (;;) {
    const bytes = random(64);
    const step = wide ? 2 : 1;
    for (let i = 0; i + step <= bytes.length; i += step) {
      const value = wide ? (bytes[i] ?? 0) * 256 + (bytes[i + 1] ?? 0) : (bytes[i] ?? 0);
      if (value < limit) return value % max;
    }
  }
}

/** Random password with every class, 20 characters by default (the app's default). */
export function generatePassword(length = 20): string {
  const n = Math.min(128, Math.max(8, Math.floor(length)));
  const classes = Object.values(CLASSES);
  const pool = classes.join('');
  const chars = classes.map((set) => set[secureIndex(set.length)] ?? '');
  while (chars.length < n) chars.push(pool[secureIndex(pool.length)] ?? '');
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = secureIndex(i + 1);
    [chars[i], chars[j]] = [chars[j] ?? '', chars[i] ?? ''];
  }
  return chars.join('');
}

let words: string[] | null = null;

/** Five EFF words joined by hyphens (the app's default passphrase). */
export function generatePassphrase(count = 5): string {
  words ??= EFF_WORDS.split(' ');
  const list = words;
  const n = Math.min(10, Math.max(4, Math.round(count)));
  return Array.from({ length: n }, () => list[secureIndex(list.length)]).join('-');
}
