import { findDuplicateGroups, mergeLogins, sitesOverlap } from '../src/vault/duplicates';
import { SecretSummary } from '../src/types';
import { resolveEntryKind } from '../src/vault/templates';

const entry = (patch: Partial<SecretSummary> & { id: string }): SecretSummary => ({
  label: 'Entry',
  tags: [],
  pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  kind: 'login',
  ...patch,
});

describe('findDuplicateGroups', () => {
  it('groups same username and overlapping site, newest first', () => {
    const groups = findDuplicateGroups([
      entry({ id: 'a', username: ' Me@X.com ', websites: ['github.com'], updatedAt: '2026-01-01T00:00:00.000Z' }),
      entry({ id: 'b', username: 'me@x.com', websites: ['gist.github.com'], updatedAt: '2026-02-01T00:00:00.000Z' }),
      entry({ id: 'c', username: 'other', websites: ['github.com'] }),
      entry({ id: 'd', username: 'me@x.com', websites: ['example.com'] }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].entries.map((e) => e.id)).toEqual(['b', 'a']);
  });

  it('never matches an app id with a web domain, and matches apps exactly', () => {
    expect(sitesOverlap('com.github.android', 'github.com')).toBe(false);
    expect(sitesOverlap('com.github.android', 'com.github.android')).toBe(true);
    expect(sitesOverlap('evilgithub.com', 'github.com')).toBe(false);
  });

  it('groups site-less logins only by username and label ignoring (imported)', () => {
    const groups = findDuplicateGroups([
      entry({ id: 'a', label: 'Netflix', username: 'u' }),
      entry({ id: 'b', label: 'Netflix (imported)', username: 'u' }),
      entry({ id: 'c', label: 'Spotify', username: 'u' }),
      entry({ id: 'd', label: 'Netflix', username: 'u', websites: ['netflix.com'] }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].entries.map((e) => e.id).sort()).toEqual(['a', 'b']);
  });

  it('never groups passkeys or other kinds', () => {
    const groups = findDuplicateGroups([
      entry({ id: 'a', kind: 'passkey', username: 'u', websites: ['github.com'] }),
      entry({ id: 'b', kind: 'passkey', username: 'u', websites: ['github.com'] }),
      entry({ id: 'c', kind: 'wifi', username: 'u', websites: ['github.com'] }),
      entry({ id: 'd', kind: 'secret', username: 'u', websites: ['github.com'] }),
    ]);
    expect(groups).toEqual([]);
  });
});

describe('mergeLogins', () => {
  const bundle = (patch: Partial<SecretSummary> & { id: string }, secret: string, extra: object = {}) => ({
    summary: entry(patch),
    secret,
    secretFields: [],
    totp: null,
    history: [],
    ...extra,
  });

  it('keeps its password, adds others to history, caps it, unions the rest', () => {
    const keep = bundle({ id: 'k', websites: ['a.com'], tags: ['x'], notes: 'n1' }, 'pw-keep');
    const o1 = bundle({ id: 'o1', websites: ['b.com'], pinned: true, collection: 'Work', notes: 'n1' }, 'pw-o1', {
      totp: 'otpauth://totp/x?secret=ABC',
      history: [{ value: 'pw-keep', replacedAt: '2020-01-01T00:00:00.000Z' }],
    });
    const merged = mergeLogins(keep, [o1], '2026-05-05T00:00:00.000Z');
    expect(merged.secret).toBe('pw-keep');
    expect(merged.history.map((h) => h.value)).toEqual(['pw-o1']);
    expect(merged.summary.websites).toEqual(['a.com', 'b.com']);
    expect(merged.summary.pinned).toBe(true);
    expect(merged.summary.collection).toBe('Work');
    expect(merged.summary.notes).toBe('n1');
    expect(merged.totp).toContain('ABC');
    expect(merged.summary.hasTotp).toBe(true);

    const many = Array.from({ length: 12 }, (_, i) => bundle({ id: `m${i}` }, `pw-${i}`));
    const capped = mergeLogins(keep, many, 'now');
    expect(capped.history).toHaveLength(10);
    expect(capped.droppedPasswords).toBe(2);
  });
});

// ---- equivalence with the original pairwise implementation ----------------------

const IMPORTED = /\s*\(imported(?:\s*\d*)?\)\s*$/i;
const nu = (e: SecretSummary) => (e.username ?? '').trim().toLowerCase();
const bl = (e: SecretSummary) => e.label.replace(IMPORTED, '').trim().toLowerCase();
const changed = (e: SecretSummary) => (e.passwordChangedAt && e.passwordChangedAt > e.updatedAt ? e.passwordChangedAt : e.updatedAt);

function naiveGroups(entries: SecretSummary[]) {
  const logins = entries.filter((e) => e.kind !== 'passkey' && resolveEntryKind(e) === 'login' && nu(e));
  const parent = logins.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const dup = (a: SecretSummary, b: SecretSummary) => {
    if (nu(a) !== nu(b)) return false;
    const as = a.websites ?? [];
    const bs = b.websites ?? [];
    if (as.length && bs.length) return as.some((x) => bs.some((y) => sitesOverlap(x, y)));
    if (!as.length && !bs.length) return bl(a).length > 0 && bl(a) === bl(b);
    return false;
  };
  for (let i = 0; i < logins.length; i++) for (let j = i + 1; j < logins.length; j++) if (dup(logins[i], logins[j])) parent[find(i)] = find(j);
  const roots = new Map<number, SecretSummary[]>();
  logins.forEach((e, i) => roots.set(find(i), [...(roots.get(find(i)) ?? []), e]));
  return [...roots.values()]
    .filter((m) => m.length > 1)
    .map((m) => m.map((e) => e.id).sort().join(','))
    .sort();
}

describe('findDuplicateGroups equivalence', () => {
  it('matches the naive pairwise grouping on randomised inputs', () => {
    let seed = 12345;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const sitePool = ['github.com', 'gist.github.com', 'a.gist.github.com', 'GitHub.com ', 'x.com', 'mail.x.com', 'com', 'co.uk', 'bbc.co.uk', 'com.github.android', 'com.x.app', ' ', '', 'evilgithub.com', 'me.com'];
    const labels = ['Netflix', 'netflix (imported)', 'Netflix (imported 2)', 'Spotify', ''];
    for (let round = 0; round < 150; round++) {
      const list: SecretSummary[] = [];
      const n = 2 + rnd(30);
      for (let i = 0; i < n; i++) {
        const sites = rnd(4) === 0 ? undefined : Array.from({ length: rnd(4) }, () => sitePool[rnd(sitePool.length)]);
        list.push(
          entry({
            id: `e${i}`,
            label: labels[rnd(labels.length)],
            username: ['u', 'U ', 'v', undefined][rnd(4)],
            websites: sites,
            kind: rnd(15) === 0 ? 'passkey' : 'login',
            updatedAt: `2026-01-${String(1 + rnd(28)).padStart(2, '0')}T00:00:00.000Z`,
          }),
        );
      }
      const got = findDuplicateGroups(list).map((g) => g.entries.map((e) => e.id).sort().join(',')).sort();
      expect(got).toEqual(naiveGroups(list));
      for (const g of findDuplicateGroups(list)) {
        const times = g.entries.map(changed);
        expect([...times].sort().reverse()).toEqual(times);
      }
    }
  });

  it('handles thousands of logins sharing one username quickly', () => {
    const list = Array.from({ length: 5000 }, (_, i) => entry({ id: `p${i}`, username: 'me@x.com', websites: [`site${i}.example.com`] }));
    list.push(entry({ id: 'dupe', username: 'me@x.com', websites: ['site42.example.com'] }));
    const start = Date.now();
    const groups = findDuplicateGroups(list);
    expect(Date.now() - start).toBeLessThan(1500);
    expect(groups).toHaveLength(1);
    expect(groups[0].entries.map((e) => e.id).sort()).toEqual(['dupe', 'p42']);
  });
});

describe('mergeLogins history order', () => {
  it('keeps the other logins live passwords ahead of stale history when capping', () => {
    const b = (id: string, secret: string, history: Array<{ value: string; replacedAt: string }> = []) => ({
      summary: entry({ id, updatedAt: '2020-01-01T00:00:00.000Z' }),
      secret,
      secretFields: [],
      totp: null,
      history,
    });
    const stale = Array.from({ length: 10 }, (_, i) => ({ value: `old-${i}`, replacedAt: `2026-0${1 + (i % 9)}-15T00:00:00.000Z` }));
    const merged = mergeLogins(b('k', 'keep', stale), [b('o1', 'live-1'), b('o2', 'live-2')], '2026-12-01T00:00:00.000Z');
    const values = merged.history.map((h) => h.value);
    expect(values).toHaveLength(10);
    expect(values.slice(0, 2).sort()).toEqual(['live-1', 'live-2']);
    expect(merged.history[0].replacedAt).toBe('2026-12-01T00:00:00.000Z');
    expect(merged.droppedPasswords).toBe(2);
  });
});
