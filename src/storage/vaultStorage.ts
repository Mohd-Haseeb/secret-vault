import * as SecureStore from 'expo-secure-store';
import { EntryField, PasswordHistoryItem, SecretSummary } from '../types';
import { BULK_WRITE_CONCURRENCY, mapWithConcurrency } from '../utils/async';
import { sanitizeAppCerts } from '../vault/appCerts';

const INDEX_KEY = 'local-secret-vault.index';
/** Last-known-good copy: the same JSON as the index, written after it succeeded. */
const INDEX_PREVIOUS_KEY = 'local-secret-vault.index.previous';
/**
 * A good copy kept aside when recovery starts the vault over (`empty` / `backup`): the next
 * save would otherwise overwrite `index.previous`, the only good copy. Never deleted by the app.
 */
const INDEX_PREVIOUS_SAVED_KEY = 'local-secret-vault.index.previous.saved';
/** A corrupt index moved aside by recovery (never deleted). Newest first. */
const INDEX_CORRUPT_KEY = 'local-secret-vault.index.corrupt';
const INDEX_CORRUPT_OLDER_KEY = 'local-secret-vault.index.corrupt.older';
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
        candidate.websites.every((site) => typeof site === 'string'))) &&
    (typeof candidate.deletedAt === 'undefined' ||
      typeof candidate.deletedAt === 'string')
  );
}

/** One shared collator: `localeCompare` builds a new one per call on Hermes. */
const tagCollator: { compare: (a: string, b: string) => number } =
  typeof Intl !== 'undefined' && typeof Intl.Collator === 'function'
    ? new Intl.Collator()
    : { compare: (a, b) => a.localeCompare(b) };

function normalizeSecretSummary(entry: SecretSummary): SecretSummary {
  const normalized: SecretSummary = {
    ...entry,
    tags: Array.isArray(entry.tags) ? [...entry.tags].sort(tagCollator.compare) : [],
    collection:
      typeof entry.collection === 'string' ? entry.collection : undefined,
    pinned: typeof entry.pinned === 'boolean' ? entry.pinned : false,
    // Malformed certs are dropped; entries without any simply keep no appCerts key.
    appCerts: sanitizeAppCerts((entry as { appCerts?: unknown }).appCerts, entry.websites),
  };
  if (typeof entry.deletedAt === 'string' && entry.deletedAt.length > 0) {
    normalized.deletedAt = entry.deletedAt;
  } else {
    delete normalized.deletedAt;
  }
  return normalized;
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
  lastCopyIds = null;
  lastCopyAt = 0;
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
    // A missing index next to a copy with entries is lost data, not a new install: refuse to
    // treat it as empty (a save would overwrite the copy). Recovery offers the copy.
    if (await hasUsableCopy()) {
      throw new Error('Secret index is missing, but a last good copy exists.');
    }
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

/**
 * Copy policy. The copy is refreshed when the set of entry ids differs from the one last
 * copied (add / delete / restore / import / recovery) or when it is older than this. Pins and
 * "last viewed / copied" stamps change neither, so they cost one write instead of two.
 */
export const INDEX_COPY_MAX_AGE_MS = 10 * 60 * 1000;
/** Entry ids in the last copy written by this process (null: unknown, so the next write copies). */
let lastCopyIds: Set<string> | null = null;
let lastCopyAt = 0;

function entryIds(entries: readonly unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const item of entries) {
    const id = (item as { id?: unknown } | null)?.id;
    if (typeof id === 'string') ids.add(id);
  }
  return ids;
}

function copyIsDue(ids: Set<string>): boolean {
  if (!lastCopyIds || Date.now() - lastCopyAt >= INDEX_COPY_MAX_AGE_MS) return true;
  if (ids.size !== lastCopyIds.size) return true;
  for (const id of ids) if (!lastCopyIds.has(id)) return true;
  return false;
}

async function hasUsableCopy(): Promise<boolean> {
  try {
    const copy = parseIndexPayload(await SecureStore.getItemAsync(INDEX_PREVIOUS_KEY, STORE_OPTIONS));
    return !!copy && copy.some(isSecretSummary);
  } catch {
    return false;
  }
}

async function writeRawIndex(entries: unknown[]): Promise<void> {
  try {
    const payload = JSON.stringify(entries);
    await SecureStore.setItemAsync(INDEX_KEY, payload, {
      keychainService: KEYCHAIN_SERVICE,
    });
    cachedIndex = entries;
    // The copy goes second: a crash between the two leaves the older copy (still good)
    // next to a good primary. Only reached after a successful primary write of an index
    // that was read and parsed, so a copy is never made of a corrupt one. A failed copy
    // write never fails the save.
    const ids = entryIds(entries);
    if (copyIsDue(ids)) {
      try {
        await SecureStore.setItemAsync(INDEX_PREVIOUS_KEY, payload, STORE_OPTIONS);
        lastCopyIds = ids;
        lastCopyAt = Date.now();
      } catch (copyError) {
        lastCopyIds = null;
        console.warn('Failed to write the index copy', copyError);
      }
    }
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

export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export type VaultIndexLoad = {
  /** Valid active entries, newest change first. */
  entries: SecretSummary[];
  /** Soft-deleted entries in Recently Deleted, newest deletion first. */
  trashed: SecretSummary[];
  /** Index items that aren't valid entries: kept in storage, but hidden from the list. */
  skipped: number;
};

/**
 * Reads the metadata index for display. Throws when it can't be read or parsed,
 * so a Keystore hiccup is never mistaken for an empty vault.
 */
export async function loadVaultIndex(): Promise<VaultIndexLoad> {
  const raw = await readRawIndexStrict();
  const valid = raw.filter(isSecretSummary);
  const entries = valid
    .filter((entry) => !entry.deletedAt)
    // ISO-8601 timestamps sort correctly as plain strings (no locale lookup).
    .sort((left, right) =>
      left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : 0,
    );
  const trashed = valid
    .filter((entry) => !!entry.deletedAt)
    .sort((left, right) => {
      const a = left.deletedAt ?? '';
      const b = right.deletedAt ?? '';
      return a < b ? 1 : a > b ? -1 : 0;
    });
  return { entries, trashed, skipped: raw.length - valid.length };
}

export const loadVaultIndexWithTrash = loadVaultIndex;

/** Permanently removes any trashed entries whose retention window (30 days) has elapsed. */
export async function purgeExpiredTrash(nowMs: number = Date.now()): Promise<string[]> {
  const { trashed } = await loadVaultIndex();
  const expired = trashed.filter((entry) => {
    if (!entry.deletedAt) return false;
    const deletedMs = Date.parse(entry.deletedAt);
    return Number.isFinite(deletedMs) && nowMs - deletedMs >= TRASH_RETENTION_MS;
  });
  const purged: string[] = [];
  for (const entry of expired) {
    try {
      await deleteSecretEntry(entry.id);
      purged.push(entry.id);
    } catch (error) {
      console.warn('Failed to purge expired trash entry', error);
    }
  }
  return purged;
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

// ---------------------------------------------------------------------------
// Index recovery
// ---------------------------------------------------------------------------

export type IndexRecoveryOption = 'previous' | 'empty' | 'backup';

export type IndexRecoveryInfo = {
  /** `corrupt`: readable but malformed. `unreadable`: the Keystore read failed.
   * `missing`: no index at all, but the last good copy has entries (lost, not a new install). */
  state: 'healthy' | 'corrupt' | 'unreadable' | 'missing';
  /** A parsable last-known-good copy exists. */
  hasPreviousCopy: boolean;
  /** Valid entries in that copy (metadata only). */
  previousCopyEntries: number;
};

function parseIndexPayload(payload: string | null): unknown[] | null {
  if (!payload) return null;
  try {
    const parsed = JSON.parse(payload) as unknown;
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Looks at the stored index and the copy without changing anything. */
export async function inspectIndexForRecovery(): Promise<IndexRecoveryInfo> {
  let state: IndexRecoveryInfo['state'] = 'healthy';
  let missing = false;
  try {
    const payload = await SecureStore.getItemAsync(INDEX_KEY, STORE_OPTIONS);
    if (payload && parseIndexPayload(payload) === null) state = 'corrupt';
    else if (!payload) missing = true;
  } catch {
    state = 'unreadable';
  }
  let copy: unknown[] | null = null;
  try {
    copy = parseIndexPayload(await SecureStore.getItemAsync(INDEX_PREVIOUS_KEY, STORE_OPTIONS));
  } catch {
    copy = null;
  }
  if (missing && copy && copy.some(isSecretSummary)) state = 'missing';
  return {
    state,
    hasPreviousCopy: copy !== null,
    previousCopyEntries: copy ? copy.filter(isSecretSummary).length : 0,
  };
}

/**
 * Recovers from a corrupt or missing index. Refuses (throws) unless the stored index is
 * readable AND malformed, or absent while a copy with entries exists: a transient Keystore
 * error or a healthy index is never "recovered". A corrupt payload is first moved aside
 * (verified by reading it back; an older aside copy is rotated, not dropped), and only then
 * replaced:
 * - `previous`: by the last-known-good copy (must parse),
 * - `empty` / `backup`: by an empty index (`backup` is followed by the normal restore). The
 *   current `index.previous` is first rotated to `index.previous.saved` (verified), because the
 *   next save would otherwise overwrite the only good copy.
 * Secret values are never touched.
 */
export async function recoverVaultIndex(option: IndexRecoveryOption): Promise<void> {
  await withIndexLock(async () => {
    const payload = await SecureStore.getItemAsync(INDEX_KEY, STORE_OPTIONS);
    const corrupt = !!payload && parseIndexPayload(payload) === null;
    const missing = !payload;
    if (!corrupt && !(missing && (await hasUsableCopy()))) {
      throw new Error('The vault index is not corrupt or missing; nothing to recover.');
    }
    const copyPayload = await SecureStore.getItemAsync(INDEX_PREVIOUS_KEY, STORE_OPTIONS);
    const copyUsable = parseIndexPayload(copyPayload) !== null;
    if (option === 'previous' && !copyUsable) {
      throw new Error('There is no usable last good copy.');
    }

    if (corrupt && payload) {
      const existingAside = await SecureStore.getItemAsync(INDEX_CORRUPT_KEY, STORE_OPTIONS);
      if (existingAside && existingAside !== payload) {
        await SecureStore.setItemAsync(INDEX_CORRUPT_OLDER_KEY, existingAside, STORE_OPTIONS);
      }
      await SecureStore.setItemAsync(INDEX_CORRUPT_KEY, payload, STORE_OPTIONS);
      if ((await SecureStore.getItemAsync(INDEX_CORRUPT_KEY, STORE_OPTIONS)) !== payload) {
        throw new Error('Could not keep the damaged index aside; nothing was changed.');
      }
    }

    if (option !== 'previous' && copyPayload && copyUsable) {
      const parsedCopy = parseIndexPayload(copyPayload);
      // Only a copy with entries displaces an earlier saved one.
      if (parsedCopy && parsedCopy.some(isSecretSummary)) {
        await SecureStore.setItemAsync(INDEX_PREVIOUS_SAVED_KEY, copyPayload, STORE_OPTIONS);
        if ((await SecureStore.getItemAsync(INDEX_PREVIOUS_SAVED_KEY, STORE_OPTIONS)) !== copyPayload) {
          throw new Error('Could not keep the last good copy aside; nothing was changed.');
        }
      }
    }

    const next = option === 'previous' && copyPayload ? copyPayload : '[]';
    await SecureStore.setItemAsync(INDEX_KEY, next, STORE_OPTIONS);
    cachedIndex = null;
    lastCopyIds = null;
    lastCopyAt = 0;
  });
}

// ---------------------------------------------------------------------------
// Orphaned secret scanner & recovery
// ---------------------------------------------------------------------------

const ORPHAN_SNAPSHOT_KEYS = [
  INDEX_CORRUPT_KEY,
  INDEX_CORRUPT_OLDER_KEY,
  INDEX_PREVIOUS_KEY,
  INDEX_PREVIOUS_SAVED_KEY,
] as const;

/** Snapshots only a repair (`recoverVaultIndex`) writes; the routine last-good copy is not one. */
const REPAIR_SNAPSHOT_KEYS = [
  INDEX_CORRUPT_KEY,
  INDEX_CORRUPT_OLDER_KEY,
  INDEX_PREVIOUS_SAVED_KEY,
] as const;

export type OrphanedSecretCandidate = {
  id: string;
  summary: SecretSummary;
};

/**
 * Whether a stored value exists, without keeping it: expo-secure-store has no existence
 * check, so the item is read (decrypted) and only its presence is kept; the text is
 * dropped at once and never parsed or returned. `'[]'` (no fields) counts as absent.
 */
async function storedValueExists(key: string): Promise<boolean> {
  try {
    const value = await SecureStore.getItemAsync(key, STORE_OPTIONS);
    return !!value && value !== '[]';
  } catch {
    return false;
  }
}

/** Ids (with their saved summary when parseable) that a snapshot lists and the index doesn't. */
async function collectOrphanCandidates(
  currentRaw: readonly unknown[],
): Promise<Map<string, SecretSummary | null>> {
  const existingIds = new Set<string>();
  for (const item of currentRaw) {
    if (isSecretSummary(item)) {
      existingIds.add(item.id);
    }
  }

  const candidates = new Map<string, SecretSummary | null>();
  for (const key of ORPHAN_SNAPSHOT_KEYS) {
    let payload: string | null = null;
    try {
      payload = await SecureStore.getItemAsync(key, STORE_OPTIONS);
    } catch {
      payload = null;
    }
    if (!payload) continue;

    const parsed = parseIndexPayload(payload);
    if (parsed) {
      for (const item of parsed) {
        if (!isSecretSummary(item) || existingIds.has(item.id)) continue;
        if (!candidates.has(item.id) || candidates.get(item.id) === null) {
          candidates.set(item.id, normalizeSecretSummary(item));
        }
      }
    }

    const idRegex = /"id"\s*:\s*"([^"\\]+)"/g;
    let match: RegExpExecArray | null;
    while ((match = idRegex.exec(payload)) !== null) {
      const id = match[1];
      if (!id || existingIds.has(id)) continue;
      if (!candidates.has(id)) {
        candidates.set(id, null);
      }
    }
  }
  return candidates;
}

/** Candidates that still have a stored value. Existence-only: no value is kept. */
async function findOrphanedIds(
  currentRaw: readonly unknown[],
): Promise<Map<string, SecretSummary | null>> {
  const candidates = await collectOrphanCandidates(currentRaw);
  const found = new Map<string, SecretSummary | null>();
  for (const [id, savedSummary] of candidates) {
    const exists =
      (await storedValueExists(secretKey(id))) ||
      (await storedValueExists(totpKey(id))) ||
      (await storedValueExists(fieldsKey(id)));
    if (exists) found.set(id, savedSummary);
  }
  return found;
}

/** Field keys (never values) of a stored fields item, for a recovered entry's metadata. */
async function storedFieldKeys(id: string): Promise<string[]> {
  try {
    const payload = await SecureStore.getItemAsync(fieldsKey(id), STORE_OPTIONS);
    if (!payload) return [];
    const parsed = JSON.parse(payload) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item: unknown) =>
        item && typeof (item as { key?: unknown }).key === 'string'
          ? (item as { key: string }).key
          : null,
      )
      .filter((key): key is string => key !== null);
  } catch {
    return [];
  }
}

async function findOrphanedSecrets(
  currentRaw: readonly unknown[],
): Promise<OrphanedSecretCandidate[]> {
  const recoverable: OrphanedSecretCandidate[] = [];
  for (const [id, savedSummary] of await findOrphanedIds(currentRaw)) {
    if (savedSummary) {
      const activeSummary: SecretSummary = { ...savedSummary };
      delete activeSummary.deletedAt;
      recoverable.push({ id, summary: activeSummary });
    } else {
      const now = new Date().toISOString();
      const shortId = id.replace(/^secret_/, '').slice(0, 8) || id.slice(0, 8);
      const hasTotp = await storedValueExists(totpKey(id));
      const fieldKeys = await storedFieldKeys(id);
      const fallback: SecretSummary = {
        id,
        label: `Recovered secret (${shortId})`,
        tags: [],
        pinned: false,
        createdAt: now,
        updatedAt: now,
        kind: 'secret',
        ...(hasTotp ? { hasTotp: true } : {}),
        ...(fieldKeys.length > 0 ? { secretFieldKeys: fieldKeys } : {}),
      };
      recoverable.push({ id, summary: fallback });
    }
  }
  return recoverable;
}

/**
 * Counts secrets whose encrypted values still exist in SecureStore but are missing from
 * the current active/trashed index. Runs without device auth, so it only looks when a
 * repair left snapshots aside (a damaged or missing index was recovered), and it only
 * checks that values exist: nothing is parsed, returned or kept.
 */
export async function scanOrphanedSecrets(): Promise<number> {
  let repaired = false;
  for (const key of REPAIR_SNAPSHOT_KEYS) {
    try {
      if (await SecureStore.getItemAsync(key, STORE_OPTIONS)) {
        repaired = true;
        break;
      }
    } catch {
      // Unreadable snapshot: treat as absent.
    }
  }
  if (!repaired) return 0;
  const raw = await readRawIndexStrict();
  return (await findOrphanedIds(raw)).size;
}

/**
 * Re-attaches orphaned secrets found in aside/previous index snapshots into the
 * active index without overwriting their existing SecureStore values.
 */
export async function recoverOrphanedSecrets(): Promise<SecretSummary[]> {
  return withIndexLock(async () => {
    const raw = await readRawIndexStrict();
    const orphans = await findOrphanedSecrets(raw);
    if (orphans.length === 0) return [];

    const taken = new Set(
      raw
        .filter(isSecretSummary)
        .filter((item) => !item.deletedAt)
        .map((item) => item.label.trim().toLocaleLowerCase()),
    );
    const toInsert: SecretSummary[] = [];
    for (const { summary } of orphans) {
      let label = summary.label;
      if (taken.has(label.trim().toLocaleLowerCase())) {
        let candidate = `${summary.label} (recovered)`;
        let n = 2;
        while (taken.has(candidate.trim().toLocaleLowerCase())) {
          candidate = `${summary.label} (recovered ${n})`;
          n += 1;
        }
        label = candidate;
      }
      taken.add(label.trim().toLocaleLowerCase());
      toInsert.push(normalizeSecretSummary(toIndexEntry({ ...summary, label })));
    }
    await writeRawIndex([...toInsert, ...raw]);
    return toInsert;
  });
}
