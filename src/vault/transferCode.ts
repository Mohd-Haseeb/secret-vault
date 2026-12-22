/**
 * The one-off password of a "move to a new phone" file: six words from the EFF list (about 77
 * bits), read off the old phone and typed on the new one.
 */
import { generatePassphrase, getWordlist } from './passphrase';

export const TRANSFER_CODE_WORDS = 6;

export function generateTransferCode(): string[] {
  // A few list words are hyphenated ("yo-yo"), which would read as two words when typed back.
  const words = getWordlist().filter((word) => !word.includes('-'));
  return generatePassphrase(
    { words: TRANSFER_CODE_WORDS, separator: 'space', capitalize: false, addNumber: false },
    words,
  ).split(' ');
}

/**
 * The exact password for what was typed, forgiving capitals, extra spaces and hyphens. Null when
 * it isn't shaped like a transfer code (an ordinary backup password is used as typed).
 */
export function normalizeTransferCode(text: string): string | null {
  const words = text
    .toLowerCase()
    .split(/[\s\-\u2010-\u2015_.,]+/)
    .filter(Boolean);
  return words.length === TRANSFER_CODE_WORDS && words.every((word) => /^[a-z]+$/.test(word))
    ? words.join(' ')
    : null;
}
