import * as Crypto from 'expo-crypto';

/**
 * Passphrase generator over the EFF large wordlist (7,776 words, CC BY 3.0 US,
 * (c) Electronic Frontier Foundation; see scripts/generate-eff-wordlist.js).
 * The list is loaded lazily on first use.
 */

export type PassphraseSeparator = 'hyphen' | 'space' | 'period' | 'underscore' | 'none';

export type PassphraseOptions = {
  words: number;
  separator: PassphraseSeparator;
  capitalize: boolean;
  /** Append one random digit (0-9) to a random word. */
  addNumber: boolean;
};

export const PASSPHRASE_WORDS_MIN = 4;
export const PASSPHRASE_WORDS_MAX = 10;

export const defaultPassphraseOptions: PassphraseOptions = {
  words: 5,
  separator: 'hyphen',
  capitalize: false,
  addNumber: false,
};

export const SEPARATOR_CHARS: Record<PassphraseSeparator, string> = {
  hyphen: '-',
  space: ' ',
  period: '.',
  underscore: '_',
  none: '',
};

let words: string[] | null = null;

export function getWordlist(): string[] {
  if (!words) {
    words = (require('./data/effWordlist') as { EFF_WORDS: string }).EFF_WORDS.split(' ');
  }
  return words;
}

/** Uniform integer in [0, max) by rejection sampling over random bytes (no modulo bias). */
export function secureIndex(max: number, randomBytes: (n: number) => Uint8Array = Crypto.getRandomBytes): number {
  if (!Number.isInteger(max) || max < 1 || max > 65536) throw new RangeError('max must be 1..65536');
  if (max === 1) return 0;
  const wide = max > 256;
  const range = wide ? 65536 : 256;
  const limit = Math.floor(range / max) * max;
  for (;;) {
    const bytes = randomBytes(64);
    const step = wide ? 2 : 1;
    for (let i = 0; i + step <= bytes.length; i += step) {
      const value = wide ? bytes[i] * 256 + bytes[i + 1] : bytes[i];
      if (value < limit) return value % max;
    }
  }
}

export function clampWordCount(n: number): number {
  const v = Number.isFinite(n) ? Math.round(n) : defaultPassphraseOptions.words;
  return Math.min(PASSPHRASE_WORDS_MAX, Math.max(PASSPHRASE_WORDS_MIN, v));
}

/** Entropy in bits: each word log2(7776), plus log2(10 * words) when a number is added (digit and position). */
export function passphraseEntropyBits(options: PassphraseOptions, wordlistSize = 7776): number {
  const n = clampWordCount(options.words);
  let bits = n * Math.log2(wordlistSize);
  if (options.addNumber) bits += Math.log2(10 * n);
  return bits;
}

export function generatePassphrase(
  options: PassphraseOptions,
  list: string[] = getWordlist(),
  randomBytes?: (n: number) => Uint8Array,
): string {
  const n = clampWordCount(options.words);
  const picked: string[] = [];
  for (let i = 0; i < n; i += 1) {
    let word = list[secureIndex(list.length, randomBytes)];
    if (options.capitalize) word = word.charAt(0).toUpperCase() + word.slice(1);
    picked.push(word);
  }
  if (options.addNumber) {
    const at = secureIndex(n, randomBytes);
    picked[at] += String(secureIndex(10, randomBytes));
  }
  return picked.join(SEPARATOR_CHARS[options.separator] ?? '-');
}
