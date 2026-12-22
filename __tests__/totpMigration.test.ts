import {
  addMigrationPayload,
  addScannedAccount,
  clearImportSession,
  readImportSession,
} from '../src/vault/totpImportSession';
import { isMigrationUri, parseMigrationUri } from '../src/vault/totpMigration';
import { buildImportItems, planTotpImport, uniqueImportLabel } from '../src/vault/totpImportPlan';
import { generateTotp, parseTotp, serializeTotp } from '../src/vault/totp';
import type { SecretSummary, TotpParams } from '../src/types';
import { account, bytesField, exportUri, HELLO, intField, payload, toUri, varint } from './support/migrationBytes';

describe('parseMigrationUri', () => {
  it('reads an account, with SHA1 and 6 digits when unspecified', () => {
    const parsed = parseMigrationUri(exportUri([{ name: 'GitHub:alice', issuer: 'GitHub' }]))!;
    expect(parsed).toEqual({
      accounts: [
        { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30, issuer: 'GitHub', account: 'alice' },
      ],
      skipped: [],
      batchSize: 1,
      batchIndex: 0,
      batchId: 0,
    });
    // The result is what the rest of the app stores and reads back.
    expect(parseTotp(serializeTotp(parsed.accounts[0]))).toEqual(parsed.accounts[0]);
    expect(generateTotp(parsed.accounts[0], 0).code).toMatch(/^\d{6}$/);
  });

  it('maps algorithm, digits and the "issuer:account" name', () => {
    const parsed = parseMigrationUri(
      exportUri([
        { name: 'Acme:bob@x.com', algorithm: 2, digits: 2, type: 2 },
        { name: 'carol', issuer: 'Zed', algorithm: 3, digits: 1 },
        { name: 'other:dave', issuer: 'Zed' },
      ]),
    )!;
    expect(parsed.accounts.map((a) => [a.issuer, a.account, a.algorithm, a.digits])).toEqual([
      ['Acme', 'bob@x.com', 'SHA256', 8],
      ['Zed', 'carol', 'SHA512', 6],
      ['Zed', 'other:dave', 'SHA1', 6],
    ]);
  });

  it('lists HOTP, MD5, short and unknown accounts as skipped instead of dropping them', () => {
    const parsed = parseMigrationUri(
      exportUri([
        { name: 'hotp', type: 1, counter: 7 },
        { name: 'md5', algorithm: 4 },
        { name: 'tiny', secret: [1, 2, 3, 4] },
        { name: 'future', algorithm: 9 },
        { issuer: 'Ok' },
      ]),
    )!;
    expect(parsed.accounts).toHaveLength(1);
    expect(parsed.skipped).toEqual([
      { name: 'hotp', reason: 'hotp' },
      { name: 'md5', reason: 'md5' },
      { name: 'tiny', reason: 'short' },
      { name: 'future', reason: 'unsupported' },
    ]);
    // 5 bytes are 8 base32 characters: the app's minimum.
    expect(parseMigrationUri(exportUri([{ secret: [1, 2, 3, 4, 5] }]))!.accounts).toHaveLength(1);
  });

  it('reads batch numbers, including a negative batch id, and skips unknown fields', () => {
    const bytes = [
      ...payload([{ name: 'a' }], { size: 3, index: 2, id: -1234567 }),
      ...intField(99, 5),
      ...bytesField(98, [1, 2, 3]),
      ...varint((97 << 3) | 5),
      0,
      0,
      0,
      0,
    ];
    expect(parseMigrationUri(toUri(bytes))).toMatchObject({ batchSize: 3, batchIndex: 2, batchId: -1234567 });
  });

  it('accepts a "+" turned into a space, and unencoded or unpadded base64', () => {
    // Secret bytes chosen so the base64 holds "+" (the leading zeros line them up).
    const bytes = payload([{ secret: [0, 0, 0xfb, 0xef, 0xbe, 0xfb, 0xef, 0xbe, 0xfb, 0xef, 0xbe] }]);
    const base64 = Buffer.from(bytes).toString('base64');
    expect(base64).toContain('+');
    const expected = parseMigrationUri(toUri(bytes))!;
    expect(expected.accounts).toHaveLength(1);
    for (const data of [base64, base64.replace(/\+/g, ' '), base64.replace(/\+/g, '%20'), base64.replace(/=+$/, '')]) {
      expect(parseMigrationUri(`otpauth-migration://offline?data=${data}`)).toEqual(expected);
    }
  });

  it('returns null for anything malformed, never throwing', () => {
    const good = payload([{ name: 'a', issuer: 'b' }], { size: 1, index: 0, id: 9 });
    const bad = [
      'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP',
      'otpauth-migration://offline',
      'otpauth-migration://offline?data=',
      'otpauth-migration://offline?data=%%%',
      'otpauth-migration://offline?data=not*base64',
      'otpauth-migration://offline?data=A',
      toUri([]),
      toUri(intField(2, 1)),
      // Length past the end, field number 0, group wire type, endless varint.
      toUri([0x0a, 0x50, 1, 2]),
      toUri([0x00, 0x00]),
      toUri([0x0b]),
      toUri([0x10, ...new Array(12).fill(0xff)]),
      toUri([0x0a, ...new Array(6).fill(0xff), 0x01]),
      // Known fields with the wrong wire type.
      toUri(intField(1, 5)),
      toUri([...bytesField(1, account({})), ...bytesField(3, [1])]),
      toUri(bytesField(1, intField(1, 5))),
      // A nested message cut short.
      toUri(bytesField(1, account({ name: 'a' }).slice(0, -1))),
      // Impossible batch numbers.
      toUri(payload([{}], { size: 2, index: 2 })),
      toUri(payload([{}], { size: 101 })),
      toUri(payload([{}], { index: -1 })),
    ];
    for (const uri of bad) expect(parseMigrationUri(uri)).toBeNull();
    // Every truncation and every single-byte corruption parses or returns null.
    for (let i = 0; i < good.length; i += 1) {
      expect(() => parseMigrationUri(toUri(good.slice(0, i)))).not.toThrow();
      for (const value of [0, 0x7f, 0xff]) {
        const mutated = [...good];
        mutated[i] = value;
        expect(() => parseMigrationUri(toUri(mutated))).not.toThrow();
      }
    }
    expect(isMigrationUri(' OTPAUTH-MIGRATION://offline?data=x')).toBe(true);
  });

  it('strips control and text-direction characters from names', () => {
    const parsed = parseMigrationUri(exportUri([{ issuer: 'Pay\u202ePal\n', name: 'a\u0000b' }]))!;
    expect(parsed.accounts[0]).toMatchObject({ issuer: 'PayPal', account: 'ab' });
  });
});

describe('import session', () => {
  beforeEach(clearImportSession);
  const part = (index: number, id = 5, name = `n${index}`) =>
    parseMigrationUri(exportUri([{ name }], { size: 3, index, id }))!;

  it('collects parts in any order, ignoring repeats', () => {
    expect(addMigrationPayload(part(2))).toBe('added');
    expect(addMigrationPayload(part(2))).toBe('duplicate');
    expect(addMigrationPayload(part(0))).toBe('added');
    expect(readImportSession()).toMatchObject({ scannedParts: 2, totalParts: 3 });
    expect(readImportSession().accounts.map((a) => a.account)).toEqual(['n0', 'n2']);
  });

  it('refuses to mix exports', () => {
    addMigrationPayload(part(0));
    expect(addMigrationPayload(part(1, 6))).toBe('otherExport');
    expect(addMigrationPayload(part(0, 5, 'someone else'))).toBe('otherExport');
    expect(readImportSession().accounts).toHaveLength(1);
  });

  it('takes ordinary codes too and forgets everything on clear', () => {
    const params = parseTotp('otpauth://totp/A:b?secret=JBSWY3DPEHPK3PXP')!;
    expect(addScannedAccount(params)).toBe('added');
    expect(addScannedAccount(params)).toBe('duplicate');
    expect(readImportSession()).toMatchObject({ scannedParts: 0, totalParts: 0 });
    clearImportSession();
    expect(readImportSession().accounts).toEqual([]);
  });
});

const entry = (patch: Partial<SecretSummary> & { id: string; label: string }): SecretSummary => ({
  tags: [],
  pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  kind: 'login',
  ...patch,
});
const totp = (issuer: string | undefined, name: string | undefined, secret = 'JBSWY3DPEHPK3PXP'): TotpParams => ({
  secret,
  algorithm: 'SHA1',
  digits: 6,
  period: 30,
  issuer,
  account: name,
});
const only = (params: TotpParams, entries: SecretSummary[]) => planTotpImport([params], entries).rows[0];

describe('planTotpImport', () => {
  it('matches by label or website, and account against username, ignoring case', () => {
    const gh = entry({ id: 'gh', label: 'Work code', websites: ['github.com'], username: 'Alice' });
    const app = entry({ id: 'ig', label: 'Photos', websites: ['com.instagram.android'] });
    expect(only(totp('GitHub', 'alice'), [gh])).toMatchObject({ targetId: 'gh', include: true });
    expect(only(totp('Instagram', 'me'), [app])).toMatchObject({ targetId: 'ig' });
    expect(only(totp('git hub', 'x'), [entry({ id: 'l', label: 'GitHub (old)' })])).toMatchObject({ targetId: 'l' });
    expect(only(totp('github.com', ''), [entry({ id: 'l', label: 'GitHub' })])).toMatchObject({ targetId: 'l' });
  });

  it('suggests nothing when unsure', () => {
    const a = entry({ id: 'a', label: 'GitHub', username: 'alice' });
    const b = entry({ id: 'b', label: 'GitHub 2', websites: ['github.com'], username: 'alice' });
    // Two logins fit.
    expect(only(totp('GitHub', 'alice'), [a, b]).targetId).toBeNull();
    // Another account's login.
    expect(only(totp('GitHub', 'bob'), [a]).targetId).toBeNull();
    // No issuer, a note with the right name, an unrelated login.
    expect(only(totp(undefined, 'alice'), [a]).targetId).toBeNull();
    expect(only(totp('Bank', ''), [entry({ id: 'n', label: 'Bank', kind: 'note' })]).targetId).toBeNull();
    // Two accounts claiming one login: neither.
    const rows = planTotpImport(
      [totp('GitHub', 'alice'), totp('GitHub', 'alice', 'KRSXG5CTMVRXEZLU')],
      [a],
    ).rows;
    expect(rows.map((r) => r.targetId)).toEqual([null, null]);
  });

  it('leaves a login that already has a code alone by default', () => {
    const has = entry({ id: 'a', label: 'GitHub', hasTotp: true });
    expect(only(totp('GitHub', 'alice'), [has])).toMatchObject({ targetId: 'a', include: false });
    expect(buildImportItems(planTotpImport([totp('GitHub', 'alice')], [has]).rows, [has])).toEqual([]);
  });

  it('merges exact repeats and names new entries uniquely', () => {
    const entries = [entry({ id: 'a', label: 'eBay', username: 'someone' })];
    const plan = planTotpImport(
      [totp('eBay', 'me'), totp('eBay', 'me'), totp('eBay', 'you'), totp(undefined, 'me@x.com')],
      entries,
    );
    expect(plan.merged).toBe(1);
    expect(buildImportItems(plan.rows, entries).map((i) => [i.label, i.targetId])).toEqual([
      ['eBay (me)', null],
      ['eBay (you)', null],
      ['me@x.com', null],
    ]);
    expect(uniqueImportLabel('eBay', undefined, entries)).toBe('eBay 2');
  });
});
