import * as SecureStore from 'expo-secure-store';
import { EntryField, PasswordHistoryItem, SecretSummary } from '../types';
import { BULK_WRITE_CONCURRENCY, mapWithConcurrency } from '../utils/async';
import { sanitizeAppCerts } from '../vault/appCerts';

const INDEX_KEY = 'local-secret-vault.index';
const KEYCHAIN_SERVICE = 'local-secret-vault';

export type PersistedSecret = SecretSummary & {
  secret: string;
  /** Secret template fields. Undefined leaves the stored value untouched; empty deletes it. */
  secretFields?: EntryField[];
  /** Normalized otpauth URI. Undefined leaves untouched; null/'' deletes. */
  totp?: string | null;
  /** Newest first. Undefined leaves untouched; empty deletes. */
  history?: PasswordHistoryItem[];
};

export const MAX_HISTORY_ITEMS = 10;

function isSecretSummary(value: unknown): value is SecretSummary {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const candidate = value as Record<string, unknown>;

  return (
    typeof candidate.id === 'string' &&
    typeof candidate.label === 'string' &&
    typeof candidate.createdAt === 'string' &&
    typeof candidate.updatedAt === 'string' &&
    (typeof candidate.collection === 'undefined' ||
      typeof candidate.collection === 'string') &&
    (typeof candidate.pinned === 'undefined' ||
      typeof candidate.pinned === 'boolean') &&
    (typeof candidate.tags === 'undefined' ||
      (Array.isArray(candidate.tags) &&
        candidate.tags.every((tag) => typeof tag === 'string'))) &&
    (typeof candidate.notes === 'string' || typeof candidate.notes === 'undefined') &&
    (typeof candidate.username === 'undefined' ||
      typeof candidate.username === 'string') &&
    (typeof candidate.websites === 'undefined' ||
      (Array.isArray(candidate.websites) &&
        candidate.websites.every((site) => typeof site === 'string')))
  );
}

/** One shared collator: `localeCompare` builds a new one per call on Hermes. */
const tagCollator: { compare: (a: string, b: string) => number } =
  typeof Intl !== 'undefined' && typeof Intl.Collator === 'function'
    ? new Intl.Collator()
    : { compare: (a, b) => a.localeCompare(b) };

function normalizeSecretSummary(entry: SecretSummary): SecretSummary {
  return {
    ...entry,
    tags: Array.isArray(entry.tags) ? [...entry.tags].sort(tagCollator.compare) : [],
    collection:
      typeof entry.collection === 'string' ? entry.collection : undefined,
    pinned: typeof entry.pinned === 'boolean' ? entry.pinned : false,
    // Malformed certs are dropped; entries without any simply keep no appCerts key.
    appCerts: sanitizeAppCerts((entry as { appCerts?: unknown }).appCerts, entry.websites),
  };
}

function normalizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function secretKey(id: string): string {
  return `local-secret-vault.secret.${normalizeId(id)}`;
}

function fieldsKey(id: string): string {
  return `local-secret-vault.fields.${normalizeId(id)}`;
}

function totpKey(id: string): string {
  return `local-secret-vault.totp.${normalizeId(id)}`;
}

function historyKey(id: string): string {
  return `local-secret-vault.history.${normalizeId(id)}`;
}

const STORE_OPTIONS = { keychainService: KEYCHAIN_SERVICE };

async function setOrDelete(key: string, value: string | null): Promise<void> {
  if (value === null || value === '') {
    await SecureStore.deleteItemAsync(key, STORE_OPTIONS);
  } else {
    await SecureStore.setItemAsync(key, value, STORE_OPTIONS);
  }
}

/**
 * The parsed index as last read or written. This module is the index's only
 * writer, so after the first read every metadata update (pin, "last viewed",
 * "last copied") skips a Keystore decrypt. Metadata only: no secret values.
 * Valid summaries in it are already normalized (once, on read, and on every
 * write), so writers never re-normalize untouched entries. Items that fail
 * `isSecretSummary` are kept as they are (never dropped from storage).
 * Treated as immutable; writers always build a new array.
 */
let cachedIndex: readonly unknown[] | null = null;

/** Test hook: forget the cached index (tests swap the underlying store). */
export function resetIndexCacheForTests(): void {
  cachedIndex = null;
}

/**
 * Reads the raw persisted index array. Throws on read or parse failure so that
 * write paths never rebuild the index from an empty fallback.
 */
async function readRawIndexStrict(): Promise<readonly unknown[]> {
  if (cachedIndex) {
    return cachedIndex;
  }
  const payload = await SecureStore.getItemAsync(INDEX_KEY, {
    keychainService: KEYCHAIN_SERVICE,
  });

  if (!payload) {
    return [];
  }

  const parsed = JSON.parse(payload) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error('Secret index is corrupt: expected an array.');
  }

  const normalized = parsed.map((item: unknown) =>
    isSecretSummary(item) ? normalizeSecretSummary(item) : item,
  );
  cachedIndex = normalized;
  return normalized;
}

async function writeRawIndex(entries: unknown[]): Promise<void> {
  try {
    await SecureStore.setItemAsync(INDEX_KEY, JSON.stringify(entries), {
      keychainService: KEYCHAIN_SERVICE,
    });
    cachedIndex = entries;
  } catch (error) {
    // Unknown what was persisted: re-read next time.
    cachedIndex = null;
    throw error;
  }
}


// All index read-modify-write operations run one at a time.
let indexQueue: Promise<unknown> = Promise.resolve();

function withIndexLock<T>(task: () => Promise<T>): Promise<T> {
  const run = indexQueue.then(task, task);
  indexQueue = run.catch(() => undefined);
  return run;
}

/** Index entries never carry secret material; unknown metadata fields are preserved. */
function toIndexEntry(entry: SecretSummary): SecretSummary {
  const {
    secret: _secret,
    secretFields: _secretFields,
    totp: _totp,
    history: _history,
    ...rest
  } = entry as SecretSummary & Record<string, unknown>;
  return rest as SecretSummary;
}

export type VaultIndexLoad = {
  /** Valid entries, newest change first. */
  entries: SecretSummary[];
  /** Index items that aren't valid entries: kept in storage, but hidden from the list. */
  skipped: number;
};

/**
 * Reads the metadata index for display. Throws when it can't be read or parsed,
 * so a Keystore hiccup is never mistaken for an empty vault.
 */
export async function loadVaultIndex(): Promise<VaultIndexLoad> {
  const raw = await readRawIndexStrict();
  const entries = raw
    .filter(isSecretSummary)
    // ISO-8601 timestamps sort correctly as plain strings (no locale lookup).
    .sort((left, right) =>
      left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : 0,
    );
  return { entries, skipped: raw.length - entries.length };
}

/** Lenient variant of `loadVaultIndex`: [] when the index can't be read. */
export async function loadSecretSummaries(): Promise<SecretSummary[]> {
  try {
    return (await loadVaultIndex()).entries;
  } catch (error) {
    console.warn('Failed to load secret index', error);
    return [];
  }
}

/** Writes one entry's secret values (independent keys, so in parallel). */
async function writeSecretValues(entry: PersistedSecret): Promise<void> {
  // An empty primary value (e.g. an open Wi-Fi network) is stored as "no key".
  const writes: Promise<void>[] = [setOrDelete(secretKey(entry.id), entry.secret)];
  if (entry.secretFields !== undefined) {
    const fields = entry.secretFields.filter((field) => field.value.length > 0);
    writes.push(
      setOrDelete(fieldsKey(entry.id), fields.length > 0 ? JSON.stringify(fields) : null),
    );
  }
  if (entry.totp !== undefined) {
    writes.push(setOrDelete(totpKey(entry.id), entry.totp));
  }
  if (entry.history !== undefined) {
    const history = entry.history.slice(0, MAX_HISTORY_ITEMS);
    writes.push(
      setOrDelete(historyKey(entry.id), history.length > 0 ? JSON.stringify(history) : null),
    );
  }
  await Promise.all(writes);
}

export async function saveSecretEntry(entry: PersistedSecret): Promise<void> {
  await saveSecretEntries([entry]);
}

/**
 * Saves several entries with a single index write (backup import). The given
 * entries move to the front of the index, in the order given.
 */
export async function saveSecretEntries(entries: readonly PersistedSecret[]): Promise<void> {
  if (entries.length === 0) {
    return;
  }
  await withIndexLock(async () => {
    const raw = await readRawIndexStrict();
    const ids = new Set(entries.map((entry) => entry.id));
    const others = raw.filter(
      (item) => !(isSecretSummary(item) && ids.has(item.id)),
    );

    // Values first, index last: a crash never leaves an index entry without its secret.
    await mapWithConcurrency(entries, BULK_WRITE_CONCURRENCY, writeSecretValues);
    // `others` came from the (normalized) cache; only the new entries need it.
    await writeRawIndex([
      ...entries.map((entry) => normalizeSecretSummary(toIndexEntry(entry))),
      ...others,
    ]);
  });
}

export type MetadataPatch = { id: string; patch: Partial<SecretSummary> };

/**
 * Merges partial metadata into index entries inside the index lock, so a patch
 * ("last viewed", "pinned") applies on top of whatever an earlier queued write
 * stored instead of overwriting it with a stale snapshot. One index write for
 * all patches; unknown ids are skipped. Never touches secret values.
 */
export async function patchSecretMetadata(patches: readonly MetadataPatch[]): Promise<void> {
  if (patches.length === 0) {
    return;
  }
  await withIndexLock(async () => {
    const raw = await readRawIndexStrict();
    const byId = new Map<string, Partial<SecretSummary>>();
    for (const { id, patch } of patches) {
      byId.set(id, { ...byId.get(id), ...toIndexEntry(patch as SecretSummary) });
    }
    let changed = false;
    const next = raw.map((item) => {
      if (!isSecretSummary(item)) {
        return item;
      }
      const patch = byId.get(item.id);
      if (!patch) {
        return item;
      }
      changed = true;
      return normalizeSecretSummary({ ...item, ...patch, id: item.id });
    });
    if (changed) {
      await writeRawIndex(next);
    }
  });
}

/** Rewrites only the metadata index entry; never touches the secret value. */
export async function updateSecretMetadata(
  summary: SecretSummary,
): Promise<void> {
  await withIndexLock(async () => {
    const raw = await readRawIndexStrict();
    let found = false;
    const next = raw.map((item) => {
      if (isSecretSummary(item) && item.id === summary.id) {
        found = true;
        return normalizeSecretSummary({ ...item, ...toIndexEntry(summary) });
      }
      return item;
    });
    if (!found) {
      throw new Error('Cannot update metadata for an unknown secret.');
    }
    await writeRawIndex(next);
  });
}

export async function deleteSecretEntry(id: string): Promise<void> {
  await withIndexLock(async () => {
    const raw = await readRawIndexStrict();
    // Index first, values second: a crash in between leaves unreachable orphan keys,
    // never a listed entry without its value (a passkey without its key would make
    // every backup unrestorable). A failed key delete is retried by deleting again.
    await writeRawIndex(raw.filter((item) => !(isSecretSummary(item) && item.id === id)));
    await Promise.all(
      [secretKey(id), fieldsKey(id), totpKey(id), historyKey(id)].map((key) =>
        SecureStore.deleteItemAsync(key, STORE_OPTIONS),
      ),
    );
  });
}

/**
 * Loader options. `strict`: rethrow read/parse failures instead of returning the
 * empty value, for paths where "couldn't read" must not be mistaken for "none"
 * (backup export, writes that carry history forward).
 */
export type LoadOptions = { strict?: boolean };

function onLoadError<T>(message: string, error: unknown, fallback: T, options?: LoadOptions): T {
  if (options?.strict) {
    throw error;
  }
  console.warn(message, error);
  return fallback;
}

export async function loadProtectedSecretValue(
  id: string,
  options?: LoadOptions,
): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(secretKey(id), {
      keychainService: KEYCHAIN_SERVICE,
    });
  } catch (error) {
    return onLoadError('Failed to load protected secret value', error, null, options);
  }
}

export async function loadSecretFields(id: string, options?: LoadOptions): Promise<EntryField[]> {
  try {
    const payload = await SecureStore.getItemAsync(fieldsKey(id), STORE_OPTIONS);
    if (!payload) return [];
    const parsed = JSON.parse(payload) as unknown;
    if (!Array.isArray(parsed)) throw new Error('Secret fields are corrupt.');
    return parsed.filter(
      (item): item is EntryField =>
        !!item &&
        typeof item.key === 'string' &&
        typeof item.label === 'string' &&
        typeof item.value === 'string',
    );
  } catch (error) {
    return onLoadError('Failed to load secret fields', error, [], options);
  }
}

export async function loadTotpUri(id: string, options?: LoadOptions): Promise<string | null> {
  try {
    return (await SecureStore.getItemAsync(totpKey(id), STORE_OPTIONS)) || null;
  } catch (error) {
    return onLoadError('Failed to load 2FA secret', error, null, options);
  }
}

export async function loadPasswordHistory(
  id: string,
  options?: LoadOptions,
): Promise<PasswordHistoryItem[]> {
  try {
    const payload = await SecureStore.getItemAsync(historyKey(id), STORE_OPTIONS);
    if (!payload) return [];
    const parsed = JSON.parse(payload) as unknown;
    if (!Array.isArray(parsed)) throw new Error('Password history is corrupt.');
    return parsed
      .filter(
        (item): item is PasswordHistoryItem =>
          !!item &&
          typeof item.value === 'string' &&
          typeof item.replacedAt === 'string',
      )
      .slice(0, MAX_HISTORY_ITEMS);
  } catch (error) {
    return onLoadError('Failed to load password history', error, [], options);
  }
}
