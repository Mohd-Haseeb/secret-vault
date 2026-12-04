import { collator, comparators, lastUsedAt, ListSortMode, parseSearchQuery, searchRank, selectCodeEntries } from '../src/components/vault/listLogic';
import { SecretSummary } from '../src/types';

const entry = (patch: Partial<SecretSummary> & { id: string }): SecretSummary => ({
  label: patch.id,
  tags: [],
  pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...patch,
});

const order = (list: SecretSummary[], mode: ListSortMode) => [...list].sort(comparators[mode]).map((e) => e.id);

describe('comparators', () => {
  const list = [
    entry({ id: 'b', label: 'banana', createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-05-01T00:00:00.000Z' }),
    entry({ id: 'a', label: 'Apple', createdAt: '2026-03-01T00:00:00.000Z', updatedAt: '2026-04-01T00:00:00.000Z' }),
    entry({ id: 'c', label: 'cherry', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' }),
  ];

  it('has a comparator for every sort mode the UI offers', () => {
    expect(Object.keys(comparators).sort()).toEqual(['alphabetical', 'created', 'recent', 'updated']);
  });

  it('alphabetical ignores case, A to Z', () => {
    expect(order(list, 'alphabetical')).toEqual(['a', 'b', 'c']);
  });

  it('alphabetical ignores accents and orders numbers naturally', () => {
    const items = [entry({ id: '10', label: 'Server 10' }), entry({ id: '2', label: 'Server 2' }), entry({ id: 'e', label: 'Étoile' }), entry({ id: 'f', label: 'Ezra' })];
    expect(order(items, 'alphabetical')).toEqual(['e', 'f', '2', '10']);
    expect(collator.compare('a', 'A')).toBe(0);
  });

  it('created: newest first', () => {
    expect(order(list, 'created')).toEqual(['a', 'b', 'c']);
  });

  it('updated: newest first', () => {
    expect(order(list, 'updated')).toEqual(['c', 'b', 'a']);
  });

  it('recent: by last use, falling back to updatedAt', () => {
    const items = [
      entry({ id: 'viewed', updatedAt: '2026-01-01T00:00:00.000Z', lastViewedAt: '2026-09-01T00:00:00.000Z' }),
      entry({ id: 'copied', updatedAt: '2026-01-01T00:00:00.000Z', lastCopiedAt: '2026-08-01T00:00:00.000Z' }),
      entry({ id: 'untouched', updatedAt: '2026-07-01T00:00:00.000Z' }),
      entry({ id: 'autofilled', updatedAt: '2026-01-01T00:00:00.000Z', lastAutofilledAt: '2026-10-01T00:00:00.000Z' }),
    ];
    expect(order(items, 'recent')).toEqual(['autofilled', 'viewed', 'copied', 'untouched']);
  });

  it('equal keys compare as 0, so a stable sort keeps the input order', () => {
    const items = [entry({ id: 'x' }), entry({ id: 'y' }), entry({ id: 'z' })];
    for (const mode of ['created', 'updated', 'recent'] as ListSortMode[]) {
      expect(comparators[mode](items[0], items[1])).toBe(0);
      expect(order(items, mode)).toEqual(['x', 'y', 'z']);
    }
  });

  it('is antisymmetric', () => {
    for (const mode of Object.keys(comparators) as ListSortMode[]) {
      const cmp = comparators[mode];
      expect(Math.sign(cmp(list[0], list[1]))).toBe(-Math.sign(cmp(list[1], list[0])));
    }
  });

  it('lastUsedAt ignores empty stamps', () => {
    expect(lastUsedAt(entry({ id: 'q', lastViewedAt: '', updatedAt: '2026-02-02T00:00:00.000Z' }))).toBe('2026-02-02T00:00:00.000Z');
  });
});

describe('selectCodeEntries (Codes view)', () => {
  const list = [
    entry({ id: '1', label: 'Zed', hasTotp: true }),
    entry({ id: '2', label: 'alpha', hasTotp: true }),
    entry({ id: '3', label: 'Mid', hasTotp: true, pinned: true }),
    entry({ id: '4', label: 'NoCode' }),
    entry({ id: '5', label: 'Beta', hasTotp: true, tags: ['work'] }),
  ];

  it('keeps only entries with a code: pinned first, then by name', () => {
    expect(selectCodeEntries(list, '').map((e) => e.id)).toEqual(['3', '2', '5', '1']);
  });

  it('filters by search, including tags', () => {
    expect(selectCodeEntries(list, 'work').map((e) => e.id)).toEqual(['5']);
    expect(selectCodeEntries(list, 'nocode')).toEqual([]);
    expect(selectCodeEntries(list, 'zzzzz')).toEqual([]);
  });
});

describe('filters combined with search (searchRank over a pre-filtered set)', () => {
  const list = [
    entry({ id: 'gh', label: 'GitHub', tags: ['work'], collection: 'Dev' }),
    entry({ id: 'gl', label: 'GitLab', tags: ['work'], collection: 'Dev' }),
    entry({ id: 'bank', label: 'Bank', tags: ['money'], collection: 'Home' }),
  ];
  const view = (query: string, tag?: string, collection?: string) => {
    const words = parseSearchQuery(query);
    return list
      .filter((e) => (!tag || e.tags.includes(tag)) && (!collection || e.collection === collection))
      .filter((e) => searchRank(e, words) !== Infinity)
      .sort((a, b) => searchRank(a, words) - searchRank(b, words) || comparators.alphabetical(a, b))
      .map((e) => e.id);
  };

  it('tag + collection + search intersect', () => {
    expect(view('git', 'work', 'Dev')).toEqual(['gh', 'gl']);
    expect(view('git', 'money')).toEqual([]);
    expect(view('', 'work', 'Home')).toEqual([]);
    expect(view('hub', 'work')).toEqual(['gh']);
  });

  it('a blank query matches everything', () => {
    expect(view('   ')).toEqual(['bank', 'gh', 'gl']);
  });
});
