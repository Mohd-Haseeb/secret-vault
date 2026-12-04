import {
  defaultPassphraseOptions,
  generatePassphrase,
  getWordlist,
  passphraseEntropyBits,
  secureIndex,
} from '../src/vault/passphrase';
import { sanitizePassphraseOptions } from '../src/storage/generatorPrefs';

describe('passphrase', () => {
  it('uses the 7776-word EFF list', () => {
    const list = getWordlist();
    expect(list).toHaveLength(7776);
    expect(list.every((w) => /^[a-z-]+$/.test(w))).toBe(true);
  });

  it('honours word count, separator, capitalise and number', () => {
    const plain = generatePassphrase({ ...defaultPassphraseOptions, words: 6, separator: 'period' });
    expect(plain.split('.')).toHaveLength(6);
    const caps = generatePassphrase({ ...defaultPassphraseOptions, separator: 'space', capitalize: true });
    expect(caps.split(' ').every((w) => /^[A-Z]/.test(w))).toBe(true);
    const num = generatePassphrase({ ...defaultPassphraseOptions, separator: 'none', addNumber: true, words: 4 });
    expect(num.match(/[0-9]/g)).toHaveLength(1);
    expect(generatePassphrase({ ...defaultPassphraseOptions, words: 99 }).split('-').length).toBeGreaterThanOrEqual(10);
  });

  it('computes entropy', () => {
    expect(passphraseEntropyBits({ ...defaultPassphraseOptions, words: 5 })).toBeCloseTo(64.62, 1);
    expect(passphraseEntropyBits({ ...defaultPassphraseOptions, words: 5, addNumber: true })).toBeGreaterThan(69);
  });

  it('secureIndex is in range, unbiased (rejects the biased tail) and validates', () => {
    // 255 would bias max=10 (limit 250), so it must be skipped.
    const bytes = new Uint8Array(64).fill(255);
    bytes[10] = 7;
    expect(secureIndex(10, () => bytes)).toBe(7);
    const counts = new Array(6).fill(0);
    for (let i = 0; i < 6000; i += 1) counts[secureIndex(6)] += 1;
    counts.forEach((c) => expect(Math.abs(c - 1000)).toBeLessThan(200));
    for (let i = 0; i < 500; i += 1) expect(secureIndex(7776)).toBeLessThan(7776);
    expect(() => secureIndex(0)).toThrow();
  });

  it('sanitises stored options', () => {
    expect(sanitizePassphraseOptions(null)).toEqual(defaultPassphraseOptions);
    expect(sanitizePassphraseOptions({ words: 99, separator: 'bad', capitalize: true }).words).toBe(10);
    expect(sanitizePassphraseOptions({ separator: 'space' }).separator).toBe('space');
  });
});
