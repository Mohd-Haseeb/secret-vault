import { filterEntries, ListFilterCache, parseSearchQuery, queryExtends, searchRank, withinOneEdit } from '../src/components/vault/listLogic';
import { SecretSummary } from '../src/types';

const e = (patch: Partial<SecretSummary>): SecretSummary => ({
  id: 'x',
  label: 'Entry',
  tags: [],
  pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...patch,
});
const rank = (entry: SecretSummary, q: string) => searchRank(entry, parseSearchQuery(q));

describe('search', () => {
  it('matches label, username, sites and notes; all words in any field', () => {
    const gh = e({ label: 'GitHub', username: 'kshitesh@mail.com', websites: ['github.com'], notes: 'work account' });
    expect(rank(gh, 'github')).toBeLessThan(Infinity);
    expect(rank(gh, 'kshitesh')).toBeLessThan(Infinity);
    expect(rank(gh, 'github work')).toBeLessThan(Infinity);
    expect(rank(gh, 'github personal')).toBe(Infinity);
  });

  it('ignores case and diacritics', () => {
    expect(rank(e({ label: 'Café Müller' }), 'CAFE muller')).toBeLessThan(Infinity);
    expect(rank(e({ label: 'Cafe' }), 'café')).toBeLessThan(Infinity);
  });

  it('tolerates one typo for words of 4+ characters only', () => {
    const gh = e({ label: 'GitHub' });
    expect(rank(gh, 'githb')).toBeLessThan(Infinity);
    expect(rank(gh, 'gitub')).toBeLessThan(Infinity);
    expect(rank(gh, 'gihtub')).toBeLessThan(Infinity);
    expect(rank(gh, 'gxthxb')).toBe(Infinity);
    expect(rank(e({ label: 'abc' }), 'abd')).toBe(Infinity);
  });

  it('ranks exact, prefix, other fields, then typos', () => {
    const exact = rank(e({ label: 'github' }), 'github');
    const prefix = rank(e({ label: 'GitHub Work' }), 'github');
    const other = rank(e({ label: 'Code', username: 'github-user' }), 'github');
    const typo = rank(e({ label: 'GitHub' }), 'githb');
    expect(exact).toBeLessThan(prefix);
    expect(prefix).toBeLessThan(other);
    expect(other).toBeLessThan(typo);
  });

  it('withinOneEdit', () => {
    expect(withinOneEdit('abcd', 'abxd')).toBe(true);
    expect(withinOneEdit('abcd', 'abd')).toBe(true);
    expect(withinOneEdit('abcd', 'abdc')).toBe(true);
    expect(withinOneEdit('abcd', 'axyd')).toBe(false);
  });

  it('is fast for 5,000 entries', () => {
    const list = Array.from({ length: 5000 }, (_, i) =>
      e({ id: String(i), label: `Service ${i}`, username: `user${i}@mail.com`, websites: [`site${i}.com`] }),
    );
    const words = parseSearchQuery('servce 4999');
    // Populate the per-entry WeakMap search index once so the timed loop measures
    // steady-state search ranking rather than cold string normalization under parallel Jest load.
    list.forEach((entry) => searchRank(entry, words));
    const start = Date.now();
    list.forEach((entry) => searchRank(entry, words));
    list.forEach((entry) => searchRank(entry, words));
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

function refWithinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  const diff = a.length - b.length;
  if (diff > 1 || diff < -1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (diff === 0) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return diff > 0 ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

function makeRnd(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state % n;
  };
}

describe('allocation-free typo matching', () => {
  it('withinOneEdit equals the slice-based reference', () => {
    const rnd = makeRnd(7);
    const alphabet = 'abc';
    const word = () => Array.from({ length: rnd(6) }, () => alphabet[rnd(3)]).join('');
    for (let i = 0; i < 20000; i++) {
      const a = word();
      const b = word();
      expect(withinOneEdit(a, b)).toBe(refWithinOneEdit(a, b));
    }
  });
});

describe('incremental filtering', () => {
  it('queryExtends only for same-length word lists that grow without entering typo mode', () => {
    expect(queryExtends(['gith'], ['githu'])).toBe(true);
    expect(queryExtends(['gi'], ['gith'])).toBe(false);
    expect(queryExtends(['gi'], ['git'])).toBe(true);
    expect(queryExtends(['git'], ['git', 'hub'])).toBe(false);
    expect(queryExtends([], ['a'])).toBe(false);
    expect(queryExtends(['abc'], ['abd'])).toBe(false);
  });

  it('gives the same result as a full pass for every typed prefix', () => {
    const rnd = makeRnd(99);
    const vocab = ['github', 'gitlab', 'gist', 'mail', 'google', 'gmail', 'bank', 'work', 'home', 'netflix', 'spotify', 'github.com', 'me@x.com'];
    const entries = Array.from({ length: 60 }, (_, i) =>
      e({
        id: `e${i}`,
        label: `${vocab[rnd(vocab.length)]} ${vocab[rnd(vocab.length)]}`,
        username: vocab[rnd(vocab.length)],
        notes: vocab[rnd(vocab.length)],
        tags: rnd(3) === 0 ? ['work'] : [],
        websites: rnd(2) === 0 ? [vocab[rnd(vocab.length)]] : undefined,
      }),
    );
    const filters = { kind: null, tag: null, collection: null };
    for (let round = 0; round < 80; round++) {
      const full = vocab[rnd(vocab.length)] + (rnd(3) === 0 ? ` ${vocab[rnd(vocab.length)]}` : '');
      // Sometimes with a typo in the middle.
      const typed = rnd(2) === 0 && full.length > 4 ? full.slice(0, 2) + 'x' + full.slice(3) : full;
      let cache: ListFilterCache | null = null;
      for (let len = 1; len <= typed.length; len++) {
        const words = parseSearchQuery(typed.slice(0, len));
        cache = filterEntries(entries, filters, words, cache);
        const fresh = filterEntries(entries, filters, words, null);
        expect(cache.matches.map((m) => m.id)).toEqual(fresh.matches.map((m) => m.id));
        expect([...cache.ranks]).toEqual([...fresh.ranks]);
      }
    }
  });

  it('does not reuse across different entries or filters', () => {
    const list = [e({ id: 'a', label: 'GitHub', tags: ['x'] }), e({ id: 'b', label: 'GitLab' })];
    const first = filterEntries(list, { kind: null, tag: null, collection: null }, ['git'], null);
    const tagged = filterEntries(list, { kind: null, tag: 'x', collection: null }, ['gith'], first);
    expect(tagged.matches.map((m) => m.id)).toEqual(['a']);
    const changed = [e({ id: 'c', label: 'GitHub Two' })];
    expect(filterEntries(changed, { kind: null, tag: null, collection: null }, ['gith'], first).matches.map((m) => m.id)).toEqual(['c']);
  });
});
