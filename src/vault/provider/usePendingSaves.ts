import { useCallback, useRef, useState } from 'react';
import {
  discardPendingSave,
  getPendingSavePassword,
  listPendingSaves,
  type NativePendingSaveMeta,
} from '../../../modules/vault-autofill';
import {
  loadProtectedSecretValue,
  loadPasswordHistory as loadStoredHistory,
  loadTotpUri,
  saveSecretEntry,
} from '../../storage/vaultStorage';
import type { PendingSave, SecretDraft, SecretSummary } from '../../types';
import { sanitizeAppCerts } from '../appCerts';
import { uniqueCaptureLabel } from '../labels';
import { resolveEntryKind } from '../templates';
import {
  createEmptyDraft,
  createSecretEntry,
  MAX_HISTORY,
  toSecretSummary,
  withListedAttachments,
} from '../vaultHelpers';
import { findLoginForCapture, warn } from './helpers';
import type { VaultCore } from './types';
import type { useAutofillSync } from './useAutofillSync';

/**
 * Adds a capture's app certs to an entry's, only for a package that has NONE stored yet.
 * A package that already has certs never gains a second signer here (no device auth on
 * this path): an impostor with the same package name must not become trusted.
 */
export function unionCerts(
  existing: Record<string, string[]> | undefined,
  captured: Record<string, string[]> | null | undefined,
): Record<string, string[]> | undefined {
  if (!captured) return existing;
  const out: Record<string, string[]> = { ...(existing ?? {}) };
  const have = new Set(Object.keys(out).map((key) => key.trim().toLowerCase()));
  for (const [pkg, hashes] of Object.entries(captured)) {
    const key = pkg.trim().toLowerCase();
    if (have.has(key)) continue;
    out[key] = Array.from(new Set(hashes));
  }
  return out;
}

export function usePendingSaves(
  {
    entriesRef,
    loadErrorRef,
    setEntries,
    setStatusMessage,
    markBackupDirty,
    ensureAccess,
    ensureIndexLoaded,
  }: Pick<
    VaultCore,
    | 'entriesRef'
    | 'loadErrorRef'
    | 'setEntries'
    | 'setStatusMessage'
    | 'markBackupDirty'
    | 'ensureAccess'
    | 'ensureIndexLoaded'
  >,
  {
    syncAutofillEntry,
    reconcileNativeCredential,
  }: Pick<ReturnType<typeof useAutofillSync>, 'syncAutofillEntry' | 'reconcileNativeCredential'>,
) {
  const [pendingSaves, setPendingSaves] = useState<PendingSave[]>([]);
  /** Metadata only: passwords stay in the native store until accepted. */
  const pendingSavesRef = useRef<PendingSave[]>([]);
  /** False when the last native list failed: the list above may be stale, never trust "empty". */
  const lastReadOkRef = useRef(true);

  /**
   * Forgets a pending save. For a one-tap save (`targetId`) whose login did not end up
   * in credential `savedTo`, the native copy written by the service is reconciled.
   */
  const resolvePendingSave = useCallback(
    async (id: string, savedTo?: string) => {
      const pending = pendingSavesRef.current.find((item) => item.id === id);
      pendingSavesRef.current = pendingSavesRef.current.filter(
        (item) => item.id !== id,
      );
      setPendingSaves(pendingSavesRef.current);
      await discardPendingSave(id);
      if (pending?.targetId && pending.targetId !== savedTo) {
        await reconcileNativeCredential(pending.targetId);
      }
    },
    [reconcileNativeCredential],
  );

  const dismissPendingSave = useCallback(
    (id: string) => resolvePendingSave(id),
    [resolvePendingSave],
  );

  /**
   * Copies one-tap autofill saves into the vault without asking: native pending saves
   * with a `targetId`, already written to the native store when the user tapped "Save"
   * in the system prompt (that tap is the confirmation, so no device auth here). Runs
   * while locked too; passwords stay in locals, never in state. Oldest first, one at a
   * time, so two captures for the same login chain into its history. Returns the ids
   * applied; a failed one stays pending and is offered in the sheet.
   */
  const applyCapturedSaves = useCallback(
    async (captured: readonly NativePendingSaveMeta[]) => {
      const applied = new Set<string>();
      const outcomes: { name: string; updated: boolean; id: string }[] = [];
      for (const item of captured) {
        const targetId = item.targetId;
        if (!targetId) {
          continue;
        }
        try {
          const password = await getPendingSavePassword(item.id);
          if (password === null) {
            continue;
          }
          const byId = entriesRef.current.find((entry) => entry.id === targetId);
          const target =
            byId && resolveEntryKind(byId) === 'login'
              ? byId
              : findLoginForCapture(entriesRef.current, item);
          const now = new Date().toISOString();
          let summary: SecretSummary;
          let totp: string | null = null;
          let quiet = false;
          if (target) {
            // Strict: a failed read must abort, not erase the history or the 2FA mirror.
            const [currentSecret, currentHistory, currentTotp] = await Promise.all([
              loadProtectedSecretValue(target.id, { strict: true }),
              loadStoredHistory(target.id, { strict: true }),
              target.hasTotp
                ? loadTotpUri(target.id, { strict: true })
                : Promise.resolve(null),
            ]);
            let history = currentHistory;
            let passwordChangedAt = target.passwordChangedAt;
            if (currentSecret !== password) {
              if (currentSecret) {
                history = [
                  { value: currentSecret, replacedAt: now },
                  ...currentHistory,
                ].slice(0, MAX_HISTORY);
              }
              passwordChangedAt = now;
            }
            // Existing certs are never dropped; the capture's are added to them.
            const certs = sanitizeAppCerts(
              unionCerts(target.appCerts, item.appCerts),
              target.websites,
            );
            const certsChanged =
              JSON.stringify(certs ?? null) !== JSON.stringify(target.appCerts ?? null);
            if (currentSecret === password) {
              // Same password: nothing to write, no history entry, no new timestamp.
              if (!certsChanged) {
                if (target.id !== targetId) {
                  await reconcileNativeCredential(targetId);
                }
                await discardPendingSave(item.id);
                applied.add(item.id);
                continue;
              }
              // Only newly verified app certs: a quiet metadata save.
              summary = { ...target, appCerts: certs };
              totp = currentTotp;
              await saveSecretEntry({ ...summary, secret: password, history });
              quiet = true;
            } else {
              summary = {
                ...target,
                updatedAt: now,
                passwordChangedAt,
                historyCount: history.length,
                // A code-only login gains a password.
                codeOnly: undefined,
                // Dismissed warnings were about the old password.
                healthIgnored: undefined,
                appCerts: certs,
              };
              totp = currentTotp;
              await saveSecretEntry({ ...summary, secret: password, history });
            }
          } else {
            const created = createSecretEntry({
              ...createEmptyDraft('login'),
              // A taken id (not a login) gets a fresh one; the native copy is reconciled below.
              id: byId ? undefined : targetId,
              label: uniqueCaptureLabel(item, entriesRef.current),
              username: item.username,
              secret: password,
              websites: item.webDomain ?? item.packageName ?? '',
              appCerts: item.appCerts ?? undefined,
            });
            const entry = { ...created, historyCount: 0, needsReview: true };
            await saveSecretEntry(entry);
            summary = toSecretSummary(entry);
          }
          setEntries((current) => [
            withListedAttachments(summary, current),
            ...current.filter((entry) => entry.id !== summary.id),
          ]);
          markBackupDirty();
          await syncAutofillEntry(summary, password, totp);
          if (summary.id !== targetId) {
            await reconcileNativeCredential(targetId);
          }
          await discardPendingSave(item.id);
          applied.add(item.id);
          if (!quiet) {
            outcomes.push({
              name: item.displayName.trim() || summary.label,
              updated: !!target,
              id: summary.id,
            });
          }
        } catch (error) {
          warn('Failed to save a login from autofill', error);
        }
      }
      if (outcomes.length === 1) {
        const [{ name, updated, id }] = outcomes;
        setStatusMessage({
          tone: 'success',
          text: updated ? `Updated password for ${name}` : `Saved login for ${name}`,
          entryId: id,
        });
      } else if (outcomes.length > 1) {
        setStatusMessage({
          tone: 'success',
          text: `Saved ${outcomes.length} logins from autofill`,
        });
      }
      return applied;
    },
    [markBackupDirty, reconcileNativeCredential, setEntries, syncAutofillEntry],
  );


  // Single flight: load and foreground can both ask, and applying twice would duplicate.
  // A call that arrives mid-run sets `rerun`, so captures that landed meanwhile are applied.
  const pendingRefreshRef = useRef<Promise<void> | null>(null);
  const rerunRef = useRef(false);

  /**
   * Re-reads pending saves from the native store, keeping METADATA only: the
   * captured passwords are never listed and are read one at a time (getPendingSavePassword)
   * when the user saves or applies one. A failed list keeps the previous list and marks the
   * read as failed (see settlePendingSaves).
   */
  const refreshOnce = useCallback(async () => {
    let native: NativePendingSaveMeta[];
    try {
      native = await listPendingSaves();
    } catch (error) {
      // Keep what we had: an unreadable store is not an empty one.
      lastReadOkRef.current = false;
      warn('Failed to read pending saves', error);
      return;
    }
    lastReadOkRef.current = true;
    const captured = native
      .filter((item) => !!item.targetId)
      .sort((left, right) => left.createdAt - right.createdAt);
    // Only against a loaded index: otherwise a known login would look new.
    if (captured.length > 0 && loadErrorRef.current === null) {
      const applied = await applyCapturedSaves(captured);
      native = native.filter((item) => !applied.has(item.id));
    }
    const next: PendingSave[] = native
      .map((item) => ({
        id: item.id,
        username: item.username,
        // Android sends null for missing values; the TS type means "absent".
        webDomain: item.webDomain ?? undefined,
        packageName: item.packageName ?? undefined,
        displayName: item.displayName,
        createdAt: item.createdAt,
        targetId: item.targetId ?? undefined,
        ...(item.appCerts ? { appCerts: item.appCerts } : {}),
      }))
      .sort((left, right) => left.createdAt - right.createdAt);
    if (JSON.stringify(next) === JSON.stringify(pendingSavesRef.current)) {
      return;
    }
    pendingSavesRef.current = next;
    setPendingSaves(next);
  }, [applyCapturedSaves]);

  const refreshPendingSaves = useCallback((): Promise<void> => {
    if (pendingRefreshRef.current) {
      rerunRef.current = true;
      return pendingRefreshRef.current;
    }
    const run = (async () => {
      do {
        rerunRef.current = false;
        await refreshOnce();
      } while (rerunRef.current);
    })().finally(() => {
      pendingRefreshRef.current = null;
    });
    pendingRefreshRef.current = run;
    return run;
  }, [refreshOnce]);

  /**
   * Before the native store is wiped: applies what can be applied, then reports whether
   * nothing is left pending (a failed or review-only save is the only copy of that password).
   */
  const settlePendingSaves = useCallback(async (): Promise<boolean> => {
    try {
      await refreshPendingSaves();
    } catch (error) {
      warn('Failed to read pending saves before clearing', error);
      return false;
    }
    // Never wipe on a failed read: "couldn't read" is not "none".
    return lastReadOkRef.current && pendingSavesRef.current.length === 0;
  }, [refreshPendingSaves]);

  const getPendingSaveCount = useCallback(() => pendingSavesRef.current.length, []);

  /**
   * The user's explicit "turn off anyway": deletes every pending save (after a fresh read, so
   * a failed read deletes nothing). Returns false when the list could not be read.
   */
  const discardAllPendingSaves = useCallback(async (): Promise<boolean> => {
    try {
      await refreshPendingSaves();
    } catch (error) {
      warn('Failed to read pending saves before discarding', error);
      return false;
    }
    if (!lastReadOkRef.current) return false;
    const ids = pendingSavesRef.current.map((item) => item.id);
    pendingSavesRef.current = [];
    setPendingSaves([]);
    for (const id of ids) {
      await discardPendingSave(id);
    }
    return true;
  }, [refreshPendingSaves]);


  /** The captured password of one pending save, straight from the native store; null if gone. */
  const readPendingSavePassword = useCallback(async (id: string) => {
    try {
      return await getPendingSavePassword(id);
    } catch (error) {
      warn('Failed to read a pending save', error);
      return null;
    }
  }, []);

  const pendingSaveGone = useCallback(() => {
    setStatusMessage({ tone: 'error', text: 'That saved login is no longer available.' });
    void refreshPendingSaves();
  }, [refreshPendingSaves]);

  const draftFromPendingSave = useCallback(
    async (id: string): Promise<SecretDraft | null> => {
      const pending = pendingSavesRef.current.find((item) => item.id === id);
      if (!pending) {
        return null;
      }
      const password = await readPendingSavePassword(id);
      if (password === null) {
        pendingSaveGone();
        return null;
      }
      return {
        ...createEmptyDraft('login'),
        label: uniqueCaptureLabel(pending, entriesRef.current),
        username: pending.username,
        secret: password,
        websites: pending.webDomain ?? pending.packageName ?? '',
        // Keeps an app package classified as an app (and its signer binding) in the editor.
        ...(pending.appCerts ? { appCerts: pending.appCerts } : {}),
      };
    },
    [pendingSaveGone, readPendingSavePassword],
  );

  const findPendingSaveMatch = useCallback((id: string) => {
    const pending = pendingSavesRef.current.find((item) => item.id === id);
    return pending ? findLoginForCapture(entriesRef.current, pending) : null;
  }, []);

  const applyPendingSaveToEntry = useCallback(
    async (pendingId: string, entryId: string) => {
      const pending = pendingSavesRef.current.find(
        (item) => item.id === pendingId,
      );
      const entry = entriesRef.current.find((item) => item.id === entryId);
      if (!pending || !entry) {
        return false;
      }
      if (!ensureIndexLoaded()) {
        return false;
      }
      const didAuthenticate = await ensureAccess(
        'Authenticate to update this password',
      );
      if (!didAuthenticate) {
        return false;
      }
      const newPassword = await readPendingSavePassword(pendingId);
      if (newPassword === null) {
        pendingSaveGone();
        return false;
      }

      try {
        const [currentSecret, currentHistory] = await Promise.all([
          loadProtectedSecretValue(entryId, { strict: true }),
          loadStoredHistory(entryId, { strict: true }),
        ]);
        const now = new Date().toISOString();
        let history = currentHistory;
        let passwordChangedAt = entry.passwordChangedAt;
        if (currentSecret !== newPassword) {
          if (currentSecret) {
            history = [
              { value: currentSecret, replacedAt: now },
              ...currentHistory,
            ].slice(0, MAX_HISTORY);
          }
          passwordChangedAt = now;
        }
        const updated: SecretSummary = {
          ...entry,
          updatedAt: now,
          passwordChangedAt,
          historyCount: history.length,
          // A code-only login gains a password.
          codeOnly: undefined,
          // Dismissed warnings were about the old password.
          healthIgnored: currentSecret === newPassword ? entry.healthIgnored : undefined,
          appCerts: sanitizeAppCerts(unionCerts(entry.appCerts, pending.appCerts), entry.websites),
        };
        await saveSecretEntry({ ...updated, secret: newPassword, history });
        setEntries((current) => [
          withListedAttachments(updated, current),
          ...current.filter((item) => item.id !== entryId),
        ]);
        const totp = entry.hasTotp ? await loadTotpUri(entryId) : null;
        await syncAutofillEntry(updated, newPassword, totp);
        markBackupDirty();
        await resolvePendingSave(pendingId, entryId);
        setStatusMessage({ tone: 'success', text: 'Password updated.' });
        return true;
      } catch (error) {
        warn('Failed to apply pending save', error);
        setStatusMessage({
          tone: 'error',
          text: 'Updating the password failed. Please try again.',
        });
        return false;
      }
    },
    [
      ensureAccess,
      ensureIndexLoaded,
      markBackupDirty,
      pendingSaveGone,
      readPendingSavePassword,
      resolvePendingSave,
      setEntries,
      syncAutofillEntry,
    ],
  );


  return {
    pendingSaves,
    resolvePendingSave,
    dismissPendingSave,
    refreshPendingSaves,
    settlePendingSaves,
    getPendingSaveCount,
    discardAllPendingSaves,
    draftFromPendingSave,
    findPendingSaveMatch,
    applyPendingSaveToEntry,
  };
}
