import { useCallback, useEffect, useRef } from 'react';
import { MetadataPatch, patchSecretMetadata } from '../../storage/vaultStorage';
import type { SecretSummary } from '../../types';
import type { VaultCore } from './types';
import { warn } from './helpers';

/** "Last viewed / copied" stamps are written in one batch after this much quiet. */
const ACTIVITY_FLUSH_MS = 2_000;

/** Batched "last viewed / copied" stamps (metadata only, one index write per burst). */
export function useActivity({
  entriesRef,
  applyPatchesToState,
}: Pick<VaultCore, 'entriesRef' | 'applyPatchesToState'>) {
  /** Unwritten lastViewedAt / lastCopiedAt stamps by entry id (flushed in one index write). */
  const pendingActivityRef = useRef(new Map<string, Partial<SecretSummary>>());
  const activityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * Writes the batched "last viewed / copied" stamps with one index write (the
   * index is one encrypted blob, so writing it per reveal or copy is costly).
   * Runs after ACTIVITY_FLUSH_MS of quiet, on going to the background and
   * before locking. Never throws.
   */
  const flushActivity = useCallback(async () => {
    if (activityTimerRef.current) {
      clearTimeout(activityTimerRef.current);
      activityTimerRef.current = null;
    }
    const pending = pendingActivityRef.current;
    if (pending.size === 0) return;
    const known = new Set(entriesRef.current.map((entry) => entry.id));
    const patches: MetadataPatch[] = [];
    for (const [id, patch] of pending) {
      if (known.has(id)) patches.push({ id, patch });
    }
    pending.clear();
    if (patches.length === 0) return;
    try {
      // State already shows these stamps (recordActivity); only the write was deferred.
      await patchSecretMetadata(patches);
    } catch (error) {
      warn('Failed to record entry activity', error);
    }
  }, []);

  /**
   * Records a metadata-only activity stamp (no updatedAt bump, no reorder): shown
   * at once, written to storage in the next batch.
   */
  const recordActivity = useCallback(
    (id: string, patch: Partial<SecretSummary>) => {
      applyPatchesToState([{ id, patch }]);
      const pending = pendingActivityRef.current;
      pending.set(id, { ...pending.get(id), ...patch });
      if (activityTimerRef.current) clearTimeout(activityTimerRef.current);
      activityTimerRef.current = setTimeout(() => {
        activityTimerRef.current = null;
        void flushActivity();
      }, ACTIVITY_FLUSH_MS);
    },
    [applyPatchesToState, flushActivity],
  );


  /**
   * Activity stamps are batched (see flushActivity): a burst of reveals and
   * copies costs one index write, and the list updates once.
   */
  const recordViewed = useCallback(
    (id: string) => recordActivity(id, { lastViewedAt: new Date().toISOString() }),
    [recordActivity],
  );

  const recordCopied = useCallback(
    (id: string) => recordActivity(id, { lastCopiedAt: new Date().toISOString() }),
    [recordActivity],
  );


  useEffect(() => {
    return () => {
      if (activityTimerRef.current) {
        clearTimeout(activityTimerRef.current);
      }
    };
  }, []);

  return { flushActivity, recordViewed, recordCopied };
}
