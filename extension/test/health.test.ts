import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generatePassphrase, generatePassword, secureIndex } from '../src/shared/generator';
import { computeHealth } from '../src/shared/health';
import { openWithPassword } from '../src/shared/open';
import { estimatePasswordStrength, isCommonPassword } from '../src/shared/strength';
import { parseCardExpiry, type VaultEntry } from '../src/shared/vault';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');

describe('common passwords and strength (app ports)', () => {
  it('finds common passwords case-insensitively', () => {
    expect(isCommonPassword('password')).toBe(true);
    expect(isCommonPassword('PassWord1')).toBe(true);
    expect(isCommonPassword('qwerty123')).toBe(true);
    expect(isCommonPassword('gh-pässwörd-🔑-not-common-x9')).toBe(false);
  });

  it('scores like the app', () => {
    expect(estimatePasswordStrength('password').score).toBe(0);
    expect(estimatePasswordStrength('abc').score).toBe(0);
    expect(estimatePasswordStrength('Tr0ub4dor&3xyzQ!').score).toBeGreaterThanOrEqual(3);
    expect(estimatePasswordStrength('aB3$eF').score).toBeLessThanOrEqual(1);
  });
});

describe('computeHealth', () => {
  it('reports common, reused and old passwords and expiring cards', async () => {
    const { payload } = await openWithPassword(fixture('manual-v1.svbackup'), 'correct horse battery staple');
    const base = payload.entries.find((e) => e.id === 'secret_github') as VaultEntry;
    const mk = (id: string, secret: string, extra: Partial<VaultEntry> = {}): VaultEntry => ({ ...base, id, secret, totp: null, ...extra });
    const now = Date.parse('2026-12-12T00:00:00Z');
    const report = computeHealth(
      [
        mk('a', 'password1'),
        mk('b', 'Same-Strong-Passw0rd!x'),
        mk('c', 'Same-Strong-Passw0rd!x'),
        mk('d', 'Unique-Strong-Passw0rd!y', { createdAt: '2020-01-01T00:00:00Z', passwordChangedAt: undefined }),
        mk('card', '4111111111111111', { kind: 'card', fields: [{ key: 'expiry', label: 'Expiry', value: '01/27' }] }),
      ],
      now,
    );
    expect(report.common).toEqual(['a']);
    expect(report.reused).toEqual([['b', 'c']]);
    expect(report.old.map((o) => o.id)).toEqual(['d']);
    expect(report.expiringCards).toEqual([{ id: 'card', expiry: '01/27', expired: false }]);
    expect(report.checkedCount).toBe(4);
    // The old but strong, unshared password doesn't count against the score.
    expect(report.score).toBe(25);
  });

  const login = (id: string, secret: string, extra: Record<string, unknown> = {}) =>
    ({
      id,
      label: id,
      kind: 'login',
      websites: [],
      fields: [],
      secret,
      totp: null,
      createdAt: '2026-01-01T00:00:00Z',
      ...extra,
    }) as unknown as VaultEntry;

  it('honours warnings dismissed on the phone', () => {
    const report = computeHealth(
      [
        login('a', 'Same-Strong-Passw0rd!x', { healthIgnored: ['reused'] }),
        login('b', 'Same-Strong-Passw0rd!x'),
        login('c', 'password1', { healthIgnored: ['common'] }),
        login('d', 'aB3$eF', { healthIgnored: ['old', 'weak'], createdAt: '2020-01-01T00:00:00Z' }),
      ],
      Date.parse('2026-12-12T00:00:00Z'),
    );
    expect(report.reused).toEqual([['b']]);
    expect(report.common).toEqual([]);
    expect(report.weak).toEqual([]);
    expect(report.old).toEqual([]);
    expect(report.score).toBe(75);
  });

  it('warns about ID documents 180 days ahead and cards 60', () => {
    const doc = (id: string, kind: 'card' | 'identity', expiry: string) =>
      login(id, '', { kind, fields: [{ key: 'expiry', label: 'Expiry', value: expiry }] });
    const report = computeHealth(
      [
        doc('soon', 'identity', '2027-05-30'),
        doc('later', 'identity', '2027-08-01'),
        doc('typo', 'identity', '2027-02-31'),
        doc('card', 'card', '05/27'),
      ],
      Date.parse('2026-12-12T12:00:00Z'),
    );
    expect(report.expiringCards).toEqual([{ id: 'soon', expiry: '2027-05-30', expired: false }]);
  });
});

describe('generators', () => {
  it('makes passwords with every class and passphrases from the EFF list', () => {
    for (let i = 0; i < 20; i += 1) {
      const pw = generatePassword(20);
      expect(pw).toHaveLength(20);
      expect(pw).toMatch(/[A-Z]/);
      expect(pw).toMatch(/[a-z]/);
      expect(pw).toMatch(/[0-9]/);
      expect(pw).toMatch(/[^A-Za-z0-9]/);
    }
    expect(generatePassphrase(5).split('-')).toHaveLength(5);
  });

  it('picks uniformly in range', () => {
    const counts = new Array(7).fill(0) as number[];
    for (let i = 0; i < 7000; i += 1) counts[secureIndex(7)] = (counts[secureIndex(7)] ?? 0) + 1;
    expect(Math.min(...counts)).toBeGreaterThan(700);
  });
});

describe('parseCardExpiry', () => {
  it('reads MM/YY and MM/YYYY', () => {
    expect(parseCardExpiry('1/27')).toEqual({ month: '01', year: '2027' });
    expect(parseCardExpiry('12 / 2031')).toEqual({ month: '12', year: '2031' });
    expect(parseCardExpiry('13/27')).toBeNull();
    expect(parseCardExpiry(undefined)).toBeNull();
  });
});
