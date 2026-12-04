import { SecretSummary, SortMode } from '../../types';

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
 * API key id, and a passkey's site, service, account and app. Other passkey
 * fields (credential id, user handle, cert hash) are opaque and only add noise.
 */
const SEARCHABLE_FIELD_KEYS = new Set([
  'ssid',
  'holder',
  'keyId',
  'rpId',
  'rpName',
  'userName',
  'userDisplayName',
  'appPackage',
  'origin',
]);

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
    .filter((field) => SEARCHABLE_FIELD_KEYS.has(field.key) && field.value)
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

/**
 * The Codes view: entries with a 2FA code that match the search, pinned first,
 * then by name (an authenticator list is scanned by name, not by date).
 */
export function selectCodeEntries(entries: readonly SecretSummary[], query: string): SecretSummary[] {
  const q = query.trim().toLowerCase();
  return entries
    .filter((entry) => entry.hasTotp && (!q || buildHaystack(entry).includes(q)))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || collator.compare(a.label, b.label));
}
