import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Deleted passkeys whose native copy may still exist (non-secret: ids only, never keys).
 * Without this, a failed `removeNativePasskey` lets the next native -> vault sync
 * re-create the entry the user deleted. An id is dropped once native removal succeeds,
 * or when the delete is undone.
 */
const KEY = 'local-secret-vault.passkeyTombstones';
const MAX_TOMBSTONES = 100;

export type PasskeyTombstone = { id: string; credentialId?: string };

export async function loadPasskeyTombstones(): Promise<PasskeyTombstone[]> {
  try {
    const parsed: unknown = JSON.parse((await AsyncStorage.getItem(KEY)) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is PasskeyTombstone =>
        !!item &&
        typeof item.id === 'string' &&
        (item.credentialId === undefined || typeof item.credentialId === 'string'),
    );
  } catch {
    return [];
  }
}

// Writes are serialized so concurrent add/remove calls can't lose each other's update.
let chain: Promise<unknown> = Promise.resolve();

function update(change: (current: PasskeyTombstone[]) => PasskeyTombstone[]): Promise<void> {
  const run = async () => {
    try {
      const next = change(await loadPasskeyTombstones()).slice(-MAX_TOMBSTONES);
      if (next.length === 0) await AsyncStorage.removeItem(KEY);
      else await AsyncStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Best effort: the delete itself must not fail because of this list.
    }
  };
  const next = chain.then(run, run);
  chain = next;
  return next as Promise<void>;
}

export function addPasskeyTombstone(tombstone: PasskeyTombstone): Promise<void> {
  return update((current) => [...current.filter((item) => item.id !== tombstone.id), tombstone]);
}

export function removePasskeyTombstones(ids: string[]): Promise<void> {
  const drop = new Set(ids);
  if (drop.size === 0) return Promise.resolve();
  return update((current) => current.filter((item) => !drop.has(item.id)));
}
