import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openWithPassword } from '../src/shared/open';
import { matchingLogins, parsePayload, searchEntries, summarize } from '../src/shared/vault';

const load = async () =>
  (await openWithPassword(readFileSync(join(__dirname, 'fixtures', 'manual-v1.svbackup'), 'utf8'), 'correct horse battery staple'))
    .payload.entries;

describe('vault entries', () => {
  it('reads kinds, code-only logins, app certs and fields like the app', async () => {
    const entries = await load();
    const byId = Object.fromEntries(entries.map((e) => [e.id, e]));
    expect(byId.secret_aws?.secret).toBe('');
    expect(byId.secret_legacy?.kind).toBe('login');
    expect(byId.secret_insta?.appCertKeys).toEqual(['com.instagram.android']);
    expect(byId.secret_card?.secretFields).toEqual([{ key: 'cvv', label: 'Security code', value: '123' }]);
  });

  it('summaries carry no secret values', async () => {
    const summaries = (await load()).map(summarize);
    const text = JSON.stringify(summaries);
    for (const secret of ['gh-pässwörd-🔑', '4111111111111111', '"123"', 'JBSWY3DPEHPK3PXP', 'MIGHAgEA']) {
      expect(text).not.toContain(secret);
    }
    const passkey = summaries.find((s) => s.kind === 'passkey');
    expect(passkey?.hasPrimary).toBe(false);
    const insta = summaries.find((s) => s.id === 'secret_insta');
    expect(insta?.domains).toEqual([]);
    expect(summaries.find((s) => s.id === 'secret_aws')).toMatchObject({ hasPrimary: false, hasTotp: true, fillable: true });
  });

  it('matches logins by exact domain or subdomain only', async () => {
    const entries = await load();
    const ids = (host: string) => matchingLogins(entries, host).map((e) => e.id);
    expect(ids('github.com')).toEqual(['secret_github']);
    expect(ids('www.github.com')).toEqual(['secret_github']);
    expect(ids('gist.github.com')).toEqual(['secret_github']);
    expect(ids('evilgithub.com')).toEqual([]);
    expect(ids('github.com.evil.io')).toEqual([]);
    expect(ids('signin.aws.amazon.com')).toEqual(['secret_aws']);
    expect(ids('aws.amazon.com')).toEqual([]);
    // A stored Android app id never matches a web page, even one at that "host".
    expect(ids('com.instagram.android')).toEqual([]);
  });

  it('searches with every word', async () => {
    const summaries = (await load()).map(summarize);
    expect(searchEntries(summaries, 'git').map((s) => s.id)).toEqual(['secret_github']);
    expect(searchEntries(summaries, 'octo work').map((s) => s.id)).toEqual(['secret_github']);
    expect(searchEntries(summaries, 'octo personal')).toEqual([]);
    expect(searchEntries(summaries, 'payment').map((s) => s.id)).toEqual(['secret_card']);
  });

  it('rejects the whole payload when one entry is malformed, like a restore', () => {
    const entry = { summary: { id: 'a', label: 'A', createdAt: 'x', updatedAt: 'x' }, secret: 's' };
    expect(parsePayload(JSON.stringify({ entries: [entry] }))?.entries).toHaveLength(1);
    expect(parsePayload(JSON.stringify({ entries: [entry, { summary: { id: '../x' } }] }))).toBeNull();
    expect(parsePayload(JSON.stringify({ entries: [{ ...entry, summary: { ...entry.summary, id: 'bad id' } }] }))).toBeNull();
    const passkey = { ...entry, summary: { ...entry.summary, kind: 'passkey', fields: [] } };
    expect(parsePayload(JSON.stringify({ entries: [passkey] }))).toBeNull();
    expect(parsePayload('nope')).toBeNull();
  });

  it('ignores inherited names as kinds', () => {
    const entry = { summary: { id: 'a', label: 'A', createdAt: 'x', updatedAt: 'x', kind: 'constructor' }, secret: 's' };
    expect(parsePayload(JSON.stringify({ entries: [entry] }))?.entries[0]?.kind).toBe('secret');
  });
});
