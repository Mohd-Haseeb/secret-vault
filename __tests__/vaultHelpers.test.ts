jest.mock('expo-crypto', () => ({
  ...jest.requireActual('expo-crypto'),
  randomUUID: () => '123e4567-e89b-12d3-a456-426614174000',
}));

import {
  createSecretEntry,
  defaultPasswordOptions,
  estimatePasswordStrength,
  generatePassword,
  isLoginEntry,
  normalizeWebsites,
} from '../src/vault/vaultHelpers';

describe('normalizeWebsites', () => {
  it('extracts hostnames from URLs and strips www, ports, paths', () => {
    expect(normalizeWebsites('https://www.GitHub.com/login?x=1')).toEqual([
      'github.com',
    ]);
    expect(normalizeWebsites('http://user:pw@example.com:8080/a#b')).toEqual([
      'example.com',
    ]);
    expect(normalizeWebsites('example.org.')).toEqual(['example.org']);
  });

  it('accepts android package names', () => {
    expect(normalizeWebsites('androidapp://com.foo.bar')).toEqual([
      'com.foo.bar',
    ]);
    expect(normalizeWebsites('com.instagram.android')).toEqual([
      'com.instagram.android',
    ]);
  });

  it('rejects junk and dedupes preserving order', () => {
    expect(
      normalizeWebsites('localhost, foo..com, bad host!, a.b c.d,\nA.B www.c.d'),
    ).toEqual(['a.b', 'c.d']);
    expect(normalizeWebsites('')).toEqual([]);
    expect(normalizeWebsites('.com, a.')).toEqual([]);
  });
});

describe('isLoginEntry', () => {
  it('detects username or websites', () => {
    expect(isLoginEntry({})).toBe(false);
    expect(isLoginEntry({ username: '  ' })).toBe(false);
    expect(isLoginEntry({ username: 'me' })).toBe(true);
    expect(isLoginEntry({ websites: ['a.b'] })).toBe(true);
  });
});

describe('generatePassword', () => {
  it('clamps length', () => {
    expect(generatePassword({ ...defaultPasswordOptions, length: 2 })).toHaveLength(8);
    expect(generatePassword({ ...defaultPasswordOptions, length: 999 })).toHaveLength(128);
  });

  it('includes every enabled class and only allowed characters', () => {
    for (let i = 0; i < 25; i += 1) {
      const pw = generatePassword({ ...defaultPasswordOptions, length: 8 });
      expect(pw).toMatch(/[A-Z]/);
      expect(pw).toMatch(/[a-z]/);
      expect(pw).toMatch(/[0-9]/);
      expect(pw).toMatch(/[^A-Za-z0-9]/);
    }
    const digits = generatePassword({
      length: 30,
      uppercase: false,
      lowercase: false,
      numbers: true,
      symbols: false,
    });
    // No class enabled except numbers -> numbers only.
    expect(digits).toMatch(/^[0-9]{30}$/);
  });

  it('falls back to lowercase and numbers when nothing is enabled', () => {
    const pw = generatePassword({
      length: 40,
      uppercase: false,
      lowercase: false,
      numbers: false,
      symbols: false,
    });
    expect(pw).toMatch(/^[a-z0-9]{40}$/);
    expect(pw).toMatch(/[a-z]/);
    expect(pw).toMatch(/[0-9]/);
  });
});

describe('estimatePasswordStrength', () => {
  it('orders weak below strong', () => {
    const empty = estimatePasswordStrength('');
    const weak = estimatePasswordStrength('abc');
    const repeated = estimatePasswordStrength('aaaaaaaaaaaa');
    const mid = estimatePasswordStrength('Tr0ub4dor');
    const strong = estimatePasswordStrength('k#9Lp!x2Qv$7mZ@4wR8n');
    expect(empty.score).toBe(0);
    expect(weak.score).toBeLessThanOrEqual(1);
    expect(repeated.score).toBeLessThan(mid.score);
    expect(mid.score).toBeLessThan(strong.score);
    expect(strong.score).toBe(4);
    expect(strong.label).toBe('Very strong');
  });
});

describe('createSecretEntry', () => {
  const draft = {
    label: ' Gh ',
    secret: ' s ',
    notes: '',
    tags: '',
    collection: '',
    username: '  me@x.com ',
    websites: 'https://www.github.com/login',
    kind: 'login' as const,
    fields: [],
    secretFields: [],
    totp: '',
  };

  it('includes username and websites and a UUID based id', () => {
    const entry = createSecretEntry(draft);
    expect(entry.username).toBe('me@x.com');
    expect(entry.websites).toEqual(['github.com']);
    expect(entry.id).toBe('secret_123e4567-e89b-12d3-a456-426614174000');
  });

  it('leaves empty login fields undefined and keeps existing ids', () => {
    const entry = createSecretEntry({ ...draft, id: 'secret_old', username: ' ', websites: 'x' });
    expect(entry.id).toBe('secret_old');
    expect(entry.username).toBeUndefined();
    expect(entry.websites).toBeUndefined();
  });
});
