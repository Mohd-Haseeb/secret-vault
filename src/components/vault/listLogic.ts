import { EntryKind, SecretSummary, SortMode } from '../../types';
import { resolveEntryKind } from '../../vault/templates';

/**
 * Pure helpers for the vault list: sorting and search text. No React, no
 * storage, so they are cheap to test.
 */

/** List sort orders. 'recent' is list-only (never persisted), so it lives here, not in SortMode. */
export type ListSortMode = SortMode | 'recent';

// One shared collator: String#localeCompare looks up locale data on every call.
export const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Newest first. ISO-8601 timestamps order correctly as plain strings. */
const newestFirst = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);

/**
 * When the entry was last used: the latest of viewed, copied and autofilled,
 * falling back to the last update for entries never used.
 */
export function lastUsedAt(entry: SecretSummary): string {
  let latest = '';
  for (const stamp of [entry.lastViewedAt, entry.lastCopiedAt, entry.lastAutofilledAt]) {
    if (stamp && stamp > latest) latest = stamp;
  }
  return latest || entry.updatedAt;
}

export const comparators: Record<ListSortMode, (a: SecretSummary, b: SecretSummary) => number> = {
  alphabetical: (a, b) => collator.compare(a.label, b.label),
  created: (a, b) => newestFirst(a.createdAt, b.createdAt),
  updated: (a, b) => newestFirst(a.updatedAt, b.updatedAt),
  recent: (a, b) => newestFirst(lastUsedAt(a), lastUsedAt(b)),
};

/**
 * Non-secret template fields worth searching: Wi-Fi network name, card holder,
 * API key id, SSH public key / fingerprint, bank name / routing, an ID document's type and
 * issuer, and a passkey's
 * site, service, account and app. Other passkey fields (credential id, user handle,
 * cert hash) are opaque and only add noise.
 */
const SEARCHABLE_FIELD_KEYS = new Set([
  'ssid',
  'holder',
  'keyId',
  'publicKey',
  'fingerprint',
  'bankName',
  'routing',
  'docType',
  'issuer',
  'rpId',
  'rpName',
  'userName',
  'userDisplayName',
  'appPackage',
  'origin',
]);

function isSearchableField(key: string): boolean {
  return SEARCHABLE_FIELD_KEYS.has(key) || key.startsWith('custom_');
}

/**
 * Entries are immutable (an update replaces the object), so each entry's
 * search text is built once and reused until that entry changes.
 */
const haystackCache = new WeakMap<SecretSummary, string>();

/** Lower-cased text a search query is matched against. Metadata only, never secret values. */
export function buildHaystack(entry: SecretSummary): string {
  const cached = haystackCache.get(entry);
  if (cached !== undefined) {
    return cached;
  }
  const fieldText = (entry.fields ?? [])
    .filter((field) => isSearchableField(field.key) && field.value)
    .map((field) => field.value)
    .join(' ');
  const haystack = [
    entry.label,
    entry.username ?? '',
    entry.notes ?? '',
    entry.collection ?? '',
    entry.tags.join(' '),
    (entry.websites ?? []).join(' '),
    fieldText,
  ]
    .join('\n')
    .toLowerCase();
  haystackCache.set(entry, haystack);
  return haystack;
}

// ---- search ------------------------------------------------------------------

/** Lower-cases and strips diacritics ("Café" -> "cafe"). */
export function normalizeSearchText(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

const TOKEN_SPLIT = /[^\p{L}\p{N}]+/u;

function tokenize(text: string): string[] {
  return text.split(TOKEN_SPLIT).filter(Boolean);
}

type SearchIndex = {
  label: string;
  labelTokens: string[];
  /** Username, sites, notes, folder, tags and searchable fields; one lower-cased blob. */
  other: string;
  /** Tokens worth typo matching (not notes: too long and too noisy). */
  typoTokens: string[];
};

const searchIndexCache = new WeakMap<SecretSummary, SearchIndex>();

function searchIndexOf(entry: SecretSummary): SearchIndex {
  const cached = searchIndexCache.get(entry);
  if (cached) return cached;
  const fieldText = (entry.fields ?? [])
    .filter((field) => isSearchableField(field.key) && field.value)
    .map((field) => field.value)
    .join(' ');
  const label = normalizeSearchText(entry.label);
  const short = normalizeSearchText(
    [entry.username ?? '', (entry.websites ?? []).join(' '), entry.tags.join(' '), entry.collection ?? '', fieldText].join('\n'),
  );
  const index: SearchIndex = {
    label,
    labelTokens: tokenize(label),
    other: `${short}\n${normalizeSearchText(entry.notes ?? '')}`,
    typoTokens: tokenize(short),
  };
  searchIndexCache.set(entry, index);
  return index;
}

/**
 * True when `a` and `b.slice(0, bLen)` differ by at most one insertion, deletion,
 * substitution or adjacent swap. Index arithmetic only: no slices, no allocations.
 */
function withinOneEditPrefix(a: string, b: string, bLen: number): boolean {
  const n = a.length;
  const m = Math.min(bLen, b.length);
  const diff = n - m;
  if (diff > 1 || diff < -1) return false;
  let i = 0;
  while (i < n && i < m && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  if (i === n && i === m) return true;
  if (diff === 0) {
    if (spanEq(a, i + 1, b, i + 1, n - i - 1)) return true; // substitution
    // swap
    return (
      i + 1 < n &&
      a.charCodeAt(i) === b.charCodeAt(i + 1) &&
      a.charCodeAt(i + 1) === b.charCodeAt(i) &&
      spanEq(a, i + 2, b, i + 2, n - i - 2)
    );
  }
  // One character longer: skip it in the longer string.
  return diff > 0 ? spanEq(a, i + 1, b, i, m - i) : spanEq(a, i, b, i + 1, n - i);
}

function spanEq(a: string, ai: number, b: string, bi: number, len: number): boolean {
  for (let k = 0; k < len; k++) {
    if (a.charCodeAt(ai + k) !== b.charCodeAt(bi + k)) return false;
  }
  return true;
}

/** True when `a` and `b` differ by at most one insertion, deletion, substitution or adjacent swap. */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  return withinOneEditPrefix(a, b, b.length);
}

const MIN_TYPO_LENGTH = 4;

/** One typo against the token or against a token prefix of the word's length (so "githb" finds "github"). */
function typoMatches(word: string, token: string): boolean {
  if (token.length < word.length - 1) return false;
  return (
    withinOneEditPrefix(word, token, token.length) ||
    withinOneEditPrefix(word, token, word.length) ||
    withinOneEditPrefix(word, token, word.length + 1) ||
    withinOneEditPrefix(word, token, word.length - 1)
  );
}

/** Search words: normalised, split on whitespace. Empty for a blank query. */
export function parseSearchQuery(query: string): string[] {
  const normalized = normalizeSearchText(query).trim();
  return normalized ? normalized.split(/\s+/) : [];
}

/** Lower is better. */
const RANK_LABEL_EXACT = 0;
const RANK_LABEL_PREFIX = 1;
const RANK_LABEL_WORD = 2;
const RANK_LABEL_SUBSTRING = 3;
const RANK_OTHER = 4;
const RANK_TYPO_LABEL = 6;
const RANK_TYPO_OTHER = 7;

function wordRank(index: SearchIndex, word: string): number {
  const { label } = index;
  if (label === word) return RANK_LABEL_EXACT;
  if (label.startsWith(word)) return RANK_LABEL_PREFIX;
  let best = Infinity;
  if (index.labelTokens.some((token) => token.startsWith(word))) best = RANK_LABEL_WORD;
  else if (label.includes(word)) best = RANK_LABEL_SUBSTRING;
  else if (index.other.includes(word)) best = RANK_OTHER;
  if (best !== Infinity || word.length < MIN_TYPO_LENGTH) return best;
  if (index.labelTokens.some((token) => typoMatches(word, token))) return RANK_TYPO_LABEL;
  if (index.typoTokens.some((token) => typoMatches(word, token))) return RANK_TYPO_OTHER;
  return Infinity;
}

/**
 * Search rank of an entry for the parsed words (see `parseSearchQuery`): every word
 * must match somewhere (label, username, sites, notes, folder, tags, searchable
 * fields). Lower is better; Infinity means no match. Never looks at secret values.
 */
export function searchRank(entry: SecretSummary, words: readonly string[]): number {
  if (words.length === 0) return 0;
  const index = searchIndexOf(entry);
  let total = 0;
  for (const word of words) {
    const rank = wordRank(index, word);
    if (rank === Infinity) return Infinity;
    total += rank;
  }
  return total;
}

/**
 * The Codes view: entries with a 2FA code that match the search, pinned first,
 * then by name (an authenticator list is scanned by name, not by date).
 */
export function selectCodeEntries(entries: readonly SecretSummary[], query: string): SecretSummary[] {
  const words = parseSearchQuery(query);
  return entries
    .filter((entry) => entry.hasTotp && searchRank(entry, words) !== Infinity)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || collator.compare(a.label, b.label));
}

// ---- list filtering with an incremental search -------------------------------------

export type ListFilters = { kind: EntryKind | null; tag: string | null; collection: string | null };

/** The last filter pass, handed back in so a longer query can start from its matches. */
export type ListFilterCache = {
  entries: readonly SecretSummary[];
  filters: ListFilters;
  words: readonly string[];
  matches: SecretSummary[];
  ranks: Map<string, number>;
};

/**
 * True when every match of `next` is certain to be a match of `prev`: same number of words,
 * each new word extends the old one (substring / prefix matching is monotonic), and no word
 * crosses into typo matching (4+ characters) that the shorter word did not have.
 */
export function queryExtends(prev: readonly string[], next: readonly string[]): boolean {
  if (prev.length === 0 || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    if (!next[i].startsWith(prev[i])) return false;
    if (prev[i].length < MIN_TYPO_LENGTH && next[i].length >= MIN_TYPO_LENGTH) return false;
  }
  return true;
}

/**
 * Filters entries by kind / tag / folder / search words. When the previous pass was over the
 * same entries and filters and the new query extends the old one, only the previous matches
 * are ranked again instead of every entry.
 */
export function filterEntries(
  entries: readonly SecretSummary[],
  filters: ListFilters,
  words: readonly string[],
  previous: ListFilterCache | null,
): ListFilterCache {
  const reuse =
    previous !== null &&
    previous.entries === entries &&
    previous.filters.kind === filters.kind &&
    previous.filters.tag === filters.tag &&
    previous.filters.collection === filters.collection &&
    queryExtends(previous.words, words);
  const source = reuse && previous ? previous.matches : entries;
  const matches: SecretSummary[] = [];
  const ranks = new Map<string, number>();
  for (const entry of source) {
    // Filters were already applied to a reused source.
    if (!reuse) {
      if (filters.kind && resolveEntryKind(entry) !== filters.kind) continue;
      if (filters.tag && !entry.tags.includes(filters.tag)) continue;
      if (filters.collection && entry.collection !== filters.collection) continue;
    }
    if (words.length > 0) {
      const rank = searchRank(entry, words);
      if (rank === Infinity) continue;
      ranks.set(entry.id, rank);
    }
    matches.push(entry);
  }
  return { entries, filters, words, matches, ranks };
}
