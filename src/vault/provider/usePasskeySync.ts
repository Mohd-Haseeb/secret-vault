import { useCallback, useRef } from 'react';
import {
  getUnsyncedPasskeys,
  markPasskeysSynced,
  removeNativePasskey,
} from '../../../modules/vault-autofill';
import {
  addPasskeyTombstone,
  loadPasskeyTombstones,
  removePasskeyTombstones,
} from '../../storage/passkeyTombstones';
import { patchSecretMetadata, saveSecretEntries } from '../../storage/vaultStorage';
import type { SecretSummary } from '../../types';
import {
  passkeyCredentialId,
  passkeyNativeId,
  passkeyToEntry,
  planPasskeySync,
} from '../passkeys';
import { normalizeLabelForComparison, toSecretSummary } from '../vaultHelpers';
import { warn } from './helpers';
import type { VaultCore } from './types';

/** An unlock right after a passkey sync (e.g. the foreground one) doesn't sync again. */
export const PASSKEY_RESYNC_MS = 5_000;

/**
 * Moves superseded vault passkeys to Recently deleted (30 days, restorable) instead of
 * deleting their keys. Returns the trashed summaries; on failure nothing is trashed and
 * the old entries stay listed (never lost).
 */
async function trashSupersededPasskeys(entries: SecretSummary[]): Promise<SecretSummary[]> {
  if (entries.length === 0) return [];
  for (const entry of entries) {
    await addPasskeyTombstone({
      id: passkeyNativeId(entry),
      credentialId: passkeyCredentialId(entry),
    });
  }
  const deletedAt = new Date().toISOString();
  try {
    await patchSecretMetadata(
      entries.map((entry) => ({ id: entry.id, patch: { deletedAt, pinned: false } })),
    );
  } catch (error) {
    warn('Failed to move superseded passkeys to Recently deleted', error);
    await removePasskeyTombstones(entries.map(passkeyNativeId)).catch(() => undefined);
    return [];
  }
  // The native copy is usually gone already (replaced in its slot); a failed removal
  // keeps the tombstone, and the next sync retries it.
  for (const entry of entries) {
    try {
      await removeNativePasskey(passkeyNativeId(entry));
      await removePasskeyTombstones([passkeyNativeId(entry)]);
    } catch (error) {
      warn('Failed to remove a superseded native passkey', error);
    }
  }
  return entries.map((entry) => ({ ...entry, pinned: false, deletedAt }));
}

/** Native <-> vault passkey sync (native -> vault here; vault -> native lives with its triggers). */
export function usePasskeySync({
  entriesRef,
  loadErrorRef,
  setEntries,
  setTrashedEntries,
  markBackupDirty,
}: Pick<
  VaultCore,
  'entriesRef' | 'loadErrorRef' | 'setEntries' | 'setTrashedEntries' | 'markBackupDirty'
>) {
  /** When the last successful native -> vault passkey sync finished. */
  const lastPasskeySyncAtRef = useRef(0);


  /**
   * Native -> vault: stores passkeys created through the system sign-in sheet as vault
   * entries (one batch), and only then confirms them natively. Deduped by native and
   * credential id. Resolves false when anything failed (nothing is lost: the native copy
   * stays unsynced and is retried). Runs are serialized.
   */
  const passkeySyncChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const syncNativePasskeys = useCallback((): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      // Deduping needs the real vault: with an unreadable index every passkey
      // would look new. Not synced means the native store is never wiped either.
      if (loadErrorRef.current !== null) {
        return false;
      }
      try {
        // Passkeys the user deleted whose native removal failed: retry it, and never
        // re-create them from the native copy below.
        let tombstones = await loadPasskeyTombstones();
        if (tombstones.length > 0) {
          const removed: string[] = [];
          for (const tombstone of tombstones) {
            try {
              await removeNativePasskey(tombstone.id);
              removed.push(tombstone.id);
            } catch (error) {
              warn('Failed to remove a deleted native passkey', error);
            }
          }
          if (removed.length > 0) {
            await removePasskeyTombstones(removed);
            tombstones = tombstones.filter((tombstone) => !removed.includes(tombstone.id));
          }
        }
        const deletedIds = new Set(tombstones.map((tombstone) => tombstone.id));
        const deletedCredentials = new Set(
          tombstones.map((tombstone) => tombstone.credentialId).filter((id): id is string => !!id),
        );
        const incoming = (await getUnsyncedPasskeys()) ?? [];
        if (incoming.length === 0) {
          lastPasskeySyncAtRef.current = Date.now();
          return true;
        }
        const { toCreate, toDeleteIds, allIds } = planPasskeySync(
          entriesRef.current,
          incoming.filter(
            (passkey) => !deletedIds.has(passkey.id) && !deletedCredentials.has(passkey.credentialId),
          ),
        );
        // Deleted ones are confirmed too, so they stop coming back as unsynced.
        for (const passkey of incoming) {
          if (deletedIds.has(passkey.id) || deletedCredentials.has(passkey.credentialId)) {
            allIds.push(passkey.id);
          }
        }
        if (toCreate.length > 0) {
          const deleteSet = new Set(toDeleteIds);
          const taken = new Set(
            entriesRef.current
              .filter((entry) => !deleteSet.has(entry.id))
              .map((entry) => normalizeLabelForComparison(entry.label)),
          );
          const toSave = toCreate.map((passkey) => passkeyToEntry(passkey, taken));
          await saveSecretEntries(toSave);
          // Superseded passkeys (same rp, user handle and binding) go to Recently deleted,
          // like a user delete: tombstoned first so this sync can't bring them back.
          const superseded = toDeleteIds
            .map((oldId) => entriesRef.current.find((entry) => entry.id === oldId))
            .filter((entry): entry is SecretSummary => !!entry);
          const trashed = await trashSupersededPasskeys(superseded);
          const trashedIds = new Set(trashed.map((entry) => entry.id));
          const summaries = toSave.map(toSecretSummary);
          const savedIds = new Set(summaries.map((summary) => summary.id));
          setEntries((current) => [
            ...summaries,
            ...current.filter((entry) => !savedIds.has(entry.id) && !trashedIds.has(entry.id)),
          ]);
          if (trashed.length > 0) {
            setTrashedEntries((current) => [
              ...trashed,
              ...current.filter((entry) => !trashedIds.has(entry.id)),
            ]);
          }
          toSave.length = 0;
          markBackupDirty();
        }
        const marked = await markPasskeysSynced(allIds);
        if (marked) lastPasskeySyncAtRef.current = Date.now();
        return marked;
      } catch (error) {
        warn('Failed to sync passkeys from the sign-in sheet', error);
        return false;
      }
    };
    const next = passkeySyncChainRef.current.then(run, run);
    passkeySyncChainRef.current = next;
    return next;
  }, [entriesRef, loadErrorRef, markBackupDirty, setEntries, setTrashedEntries]);


  return { syncNativePasskeys, lastPasskeySyncAtRef };
}
