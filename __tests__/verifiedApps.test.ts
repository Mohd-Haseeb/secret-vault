jest.mock('../modules/vault-autofill', () => ({ deriveKeyPbkdf2Native: jest.fn() }));
jest.mock('expo-crypto', () => require('./support/expoCryptoMock'));
jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    getItemAsync: async (k: string) => store.get(k) ?? null,
    setItemAsync: async (k: string, v: string) => void store.set(k, v),
    deleteItemAsync: async (k: string) => void store.delete(k),
  };
});

import { buildBackupPayload, parseBackupPayload } from '../src/backup';
import { sanitizeAppCerts, verifiedAppPatches } from '../src/vault/appCerts';
import { createEmptyDraft, createSecretEntry } from '../src/vault/vaultHelpers';

const H1 = 'A'.repeat(43);
const H2 = 'b-_'.repeat(14) + 'b';

describe('sanitizeAppCerts', () => {
  it('keeps valid hashes, lowercases packages, drops junk', () => {
    expect(
      sanitizeAppCerts({ 'Com.Foo': [H1, 'nope', H1, 5], 'com.bad': 'x', '': [H1] }),
    ).toEqual({ 'com.foo': [H1] });
  });
  it('returns undefined for non-objects and empty results', () => {
    expect(sanitizeAppCerts(undefined)).toBeUndefined();
    expect(sanitizeAppCerts([H1])).toBeUndefined();
    expect(sanitizeAppCerts('x')).toBeUndefined();
    expect(sanitizeAppCerts({ 'com.foo': ['short'] })).toBeUndefined();
  });
  it('drops packages the entry no longer lists', () => {
    expect(sanitizeAppCerts({ 'com.foo': [H1], 'com.bar': [H2] }, ['com.bar'])).toEqual({
      'com.bar': [H2],
    });
  });
});

describe('createSecretEntry', () => {
  it('prunes appCerts to listed websites; old drafts without it still work', () => {
    const draft = {
      ...createEmptyDraft('login'),
      label: 'x',
      secret: 's',
      websites: 'com.foo.app',
      appCerts: { 'com.foo.app': [H1], 'com.gone': [H2] },
    };
    expect(createSecretEntry(draft).appCerts).toEqual({ 'com.foo.app': [H1] });
    const legacy = { ...createEmptyDraft('login'), label: 'y', secret: 's', websites: 'com.foo.app' };
    expect(createSecretEntry(legacy).appCerts).toBeUndefined();
  });
});

describe('backup validation', () => {
  const base = {
    id: 'a',
    label: 'A',
    tags: [],
    pinned: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    websites: ['com.foo.app'],
  };
  const roundTrip = (appCerts: unknown) =>
    parseBackupPayload(
      JSON.stringify(
        buildBackupPayload(
          [{ summary: { ...base, appCerts } as never, secret: 's', secretFields: [], totp: null, history: [] }],
          '1',
        ),
      ),
    )?.entries[0].summary;

  it('round-trips valid certs', () => {
    expect(roundTrip({ 'com.foo.app': [H1] })?.appCerts).toEqual({ 'com.foo.app': [H1] });
  });
  it('drops malformed values without rejecting the backup', () => {
    expect(roundTrip('garbage')?.appCerts).toBeUndefined();
    expect(roundTrip({ 'com.foo.app': ['bad'] })?.appCerts).toBeUndefined();
    expect(roundTrip({ 'com.other': [H1] })?.appCerts).toBeUndefined();
  });
  it('old backups without the field restore fine', () => {
    expect(roundTrip(undefined)?.appCerts).toBeUndefined();
  });
});

describe('verifiedAppPatches', () => {
  const entries = [
    { id: 'a', websites: ['com.foo.app', 'github.com'], appCerts: undefined },
    { id: 'b', websites: ['com.bar'], appCerts: { 'com.bar': [H1] } },
  ];
  it('builds one merged patch per entry', () => {
    const patches = verifiedAppPatches(entries, [
      { id: 'a', packageName: 'com.foo.app', certs: [H1] },
      { id: 'a', packageName: 'github.com', certs: [H2] },
      { id: 'zzz', packageName: 'com.foo.app', certs: [H1] },
    ]);
    expect(patches).toEqual([{ id: 'a', patch: { appCerts: { 'com.foo.app': [H1], 'github.com': [H2] } } }]);
  });
  it('ignores packages the entry does not list, bad hashes and no-op repeats', () => {
    expect(verifiedAppPatches(entries, [{ id: 'a', packageName: 'com.nope', certs: [H1] }])).toEqual([]);
    expect(verifiedAppPatches(entries, [{ id: 'a', packageName: 'com.foo.app', certs: ['bad'] }])).toEqual([]);
    expect(verifiedAppPatches(entries, [{ id: 'b', packageName: 'com.bar', certs: [H1] }])).toEqual([]);
  });
  it('replaces the cert when the same package is remembered again', () => {
    expect(verifiedAppPatches(entries, [{ id: 'b', packageName: 'com.bar', certs: [H2] }])).toEqual([
      { id: 'b', patch: { appCerts: { 'com.bar': [H2] } } },
    ]);
  });
});
