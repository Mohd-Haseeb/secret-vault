import { useCallback, useRef } from 'react';
import { AccessibilityInfo } from 'react-native';
import {
  removeNativePasskey,
  upsertNativePasskeys,
} from '../../../modules/vault-autofill';
import {
  addPasskeyTombstone,
  removePasskeyTombstones,
} from '../../storage/passkeyTombstones';
import {
  deleteSecretEntry,
  loadPasswordHistory as loadStoredHistory,
  loadProtectedSecretValue,
  loadTotpUri,
  type MetadataPatch,
  patchSecretMetadata,
  saveSecretEntry,
} from '../../storage/vaultStorage';
import type { EntryField, SecretDraft, SecretSummary } from '../../types';
import {
  entryToNativePasskey,
  passkeyCredentialId,
  passkeyNativeId,
} from '../passkeys';
import { resolveEntryKind } from '../templates';
import {
  createEmptyDraft,
  createSecretEntry,
  isCodeOnlyDraft,
  isOpenWifi,
  MAX_HISTORY,
  normalizeLabelForComparison,
  parseTotp,
  toSecretSummary,
  withListedAttachments,
} from '../vaultHelpers';
import { mirrorsToAutofill, warn } from './helpers';
import type { VaultCore } from './types';
import type { useAutofillSync } from './useAutofillSync';
import type { usePendingSaves } from './usePendingSaves';
import type { useRevealActions } from './useRevealActions';
import type { useUndoBuffer } from './useUndoBuffer';

/** Undo window after a delete; longer with a screen reader (WCAG 2.2.1 timing). */
const UNDO_WINDOW_MS = 8_000;
const UNDO_WINDOW_SCREEN_READER_MS = 20_000;

function uniqueRestoredLabel(label: string, active: readonly SecretSummary[]): string {
  const taken = new Set(active.map((entry) => normalizeLabelForComparison(entry.label)));
  if (!taken.has(normalizeLabelForComparison(label))) return label;
  let candidate = `${label} (restored)`;
  let n = 2;
  while (taken.has(normalizeLabelForComparison(candidate))) {
    candidate = `${label} (restored ${n})`;
    n += 1;
  }
  return candidate;
}

/** Create / edit / delete / trash / batch updates / undo / pin, plus the metadata-only "reviewed" marker. */
export function useEntryActions(
  {
    entriesRef,
    trashedEntriesRef,
    settingsRef,
    sessionLockedRef,
    setEntries,
    setTrashedEntries,
    applyPatchesToState,
    setStatusMessage,
    markBackupDirty,
    ensureAccess,
    ensureStrongAccess,
    ensureIndexLoaded,
  }: Pick<
    VaultCore,
    | 'entriesRef'
    | 'trashedEntriesRef'
    | 'settingsRef'
    | 'sessionLockedRef'
    | 'setEntries'
    | 'setTrashedEntries'
    | 'applyPatchesToState'
    | 'setStatusMessage'
    | 'markBackupDirty'
    | 'ensureAccess'
    | 'ensureStrongAccess'
    | 'ensureIndexLoaded'
  >,
  {
    syncAutofillEntry,
    removeAutofillEntry,
  }: Pick<ReturnType<typeof useAutofillSync>, 'syncAutofillEntry' | 'removeAutofillEntry'>,
  { resolvePendingSave }: Pick<ReturnType<typeof usePendingSaves>, 'resolvePendingSave'>,
  { revealSecretBundle }: Pick<ReturnType<typeof useRevealActions>, 'revealSecretBundle'>,
  {
    setUndoLabel,
    pendingUndoRef,
    undoTimeoutRef,
    clearPendingUndo,
  }: Pick<
    ReturnType<typeof useUndoBuffer>,
    'setUndoLabel' | 'pendingUndoRef' | 'undoTimeoutRef' | 'clearPendingUndo'
  >,
) {
  /** A save is being written; a second tap on Save is ignored (no duplicates). */
  const saveInFlightRef = useRef(false);
  const undoInFlightRef = useRef(false);


  const saveDraft = useCallback(
    async (draft: SecretDraft, options?: { pendingSaveId?: string }) => {
      // Passkeys only come from the sign-in sheet; an existing one can change label,
      // folder, tags and notes (its key and public fields are kept as stored).
      const editingPasskey =
        !!draft.id && entriesRef.current.find((e) => e.id === draft.id)?.kind === 'passkey';
      if (draft.kind === 'passkey' && !editingPasskey) {
        setStatusMessage({
          tone: 'error',
          text: "Passkeys are created through Android’s sign-in sheet.",
        });
        return false;
      }
      if (
        !draft.label.trim() ||
        (!draft.secret.trim() &&
          !isOpenWifi(draft) &&
          !editingPasskey &&
          !isCodeOnlyDraft(draft))
      ) {
        setStatusMessage({
          tone: 'error',
          text: 'Label and secret value are required.',
        });
        return false;
      }
      if (saveInFlightRef.current) {
        return false;
      }
      // Duplicate checks and history need the real vault, not an unreadable one.
      if (!ensureIndexLoaded()) {
        return false;
      }
      saveInFlightRef.current = true;
      try {
        if (
          draft.kind === 'wifi' &&
          !(draft.fields ?? []).find((field) => field.key === 'ssid')?.value.trim()
        ) {
          setStatusMessage({
            tone: 'error',
            text: 'Network name is required.',
          });
          return false;
        }

        const normalizedDraftLabel = normalizeLabelForComparison(draft.label);
        const hasDuplicateLabel = entriesRef.current.some(
          (entry) =>
            entry.id !== draft.id &&
            normalizeLabelForComparison(entry.label) === normalizedDraftLabel,
        );

        if (hasDuplicateLabel) {
          setStatusMessage({
            tone: 'error',
            text: 'An entry with this name already exists.',
          });
          return false;
        }

        if (draft.totp?.trim() && !parseTotp(draft.totp)) {
          setStatusMessage({
            tone: 'error',
            text: "That 2FA secret isn’t valid",
          });
          return false;
        }

        try {
          const existingEntry = draft.id
            ? entriesRef.current.find((entry) => entry.id === draft.id)
            : undefined;
          const created = createSecretEntry(
            draft,
            existingEntry?.pinned ?? false,
          );
          let nextEntry = created;

          if (existingEntry && editingPasskey) {
            const currentSecret = await loadProtectedSecretValue(existingEntry.id, {
              strict: true,
            });
            if (!currentSecret) {
              throw new Error('The passkey key could not be read');
            }
            nextEntry = {
              ...existingEntry,
              label: created.label,
              notes: created.notes,
              tags: created.tags,
              collection: created.collection,
              updatedAt: created.updatedAt,
              secret: currentSecret,
            };
          } else if (existingEntry) {
            // Strict: a failed read must abort the save, not erase the history.
            const [currentSecret, currentHistory] = await Promise.all([
              loadProtectedSecretValue(existingEntry.id, { strict: true }),
              loadStoredHistory(existingEntry.id, { strict: true }),
            ]);
            let history = currentHistory;
            let passwordChangedAt = existingEntry.passwordChangedAt;
            if (currentSecret && currentSecret !== created.secret) {
              history = [
                { value: currentSecret, replacedAt: created.updatedAt },
                ...currentHistory,
              ].slice(0, MAX_HISTORY);
              passwordChangedAt = created.updatedAt;
            }
            nextEntry = {
              ...existingEntry,
              ...created,
              // Saving in the editor counts as reviewing an autofill save.
              needsReview: undefined,
              passwordChangedAt,
              history,
              historyCount: history.length,
              // Dismissed health warnings were about the old password.
              healthIgnored:
                (currentSecret ?? '') === created.secret ? existingEntry.healthIgnored : undefined,
            };
          } else {
            nextEntry = { ...created, historyCount: 0 };
          }

          await saveSecretEntry(nextEntry);
          const summary = withListedAttachments(toSecretSummary(nextEntry), entriesRef.current);
          setEntries((current) => [
            summary,
            ...current.filter((entry) => entry.id !== nextEntry.id),
          ]);
          setStatusMessage(null);
          markBackupDirty();
          await syncAutofillEntry(summary, nextEntry.secret, nextEntry.totp);
          if (options?.pendingSaveId) {
            await resolvePendingSave(options.pendingSaveId, nextEntry.id);
          }
          return true;
        } catch (error) {
          console.warn('Failed to save protected secret', error);
          setStatusMessage({
            tone: 'error',
            text: 'Saving failed. Make sure device security is enabled and try again.',
          });
          return false;
        }
      } finally {
        saveInFlightRef.current = false;
      }
    },
    [ensureIndexLoaded, markBackupDirty, resolvePendingSave, setEntries, syncAutofillEntry],
  );

  const deleteSecret = useCallback(
    async (id: string) => {
      try {
        const initial = entriesRef.current.find((item) => item.id === id);
        if (!initial) {
          return false;
        }

        const didAuthenticate = await ensureAccess('Authenticate to delete this secret');
        if (!didAuthenticate) {
          return false;
        }

        const entry = entriesRef.current.find((item) => item.id === id);
        if (!entry) {
          return false;
        }

        // Written first: a crash or failed native removal below must not let the sync
        // bring the passkey back while trashed. Dropped once native removal succeeds (or on restore).
        if (entry.kind === 'passkey') {
          await addPasskeyTombstone({
            id: passkeyNativeId(entry),
            credentialId: passkeyCredentialId(entry),
          });
        }
        const deletedAt = new Date().toISOString();
        try {
          await patchSecretMetadata([{ id, patch: { deletedAt, pinned: false } }]);
        } catch (error) {
          if (entry.kind === 'passkey') {
            await removePasskeyTombstones([passkeyNativeId(entry)]).catch(() => undefined);
          }
          throw error;
        }

        // As listed now: a file may have been added while this was being written.
        const latest = entriesRef.current.find((item) => item.id === id) ?? entry;
        const trashed: SecretSummary = { ...latest, pinned: false, deletedAt };
        setEntries((current) => current.filter((item) => item.id !== id));
        setTrashedEntries((current) => [
          trashed,
          ...current.filter((item) => item.id !== id),
        ]);
        // Immediately, not after the undo window: Undo marks dirty again.
        markBackupDirty();
        clearPendingUndo();
        // Screen-reader users need longer to find the Undo button (WCAG 2.2.1).
        const screenReader = await Promise.resolve()
          .then(() => AccessibilityInfo.isScreenReaderEnabled())
          .catch(() => false);
        // The vault may have locked during the awaits above: don't keep Undo past a lock.
        if (sessionLockedRef.current) {
          setStatusMessage(null);
          await removeAutofillEntry(id);
          if (entry.kind === 'passkey') {
            await removeNativePasskey(passkeyNativeId(entry)).then(
              () => removePasskeyTombstones([passkeyNativeId(entry)]),
              () => undefined,
            );
          }
          return true;
        }
        pendingUndoRef.current = { id: entry.id, label: entry.label };
        setUndoLabel(entry.label);
        undoTimeoutRef.current = setTimeout(
          clearPendingUndo,
          screenReader ? UNDO_WINDOW_SCREEN_READER_MS : UNDO_WINDOW_MS,
        );
        // The undo banner names the entry and announces itself; no second toast.
        setStatusMessage(null);
        await removeAutofillEntry(id);
        if (entry.kind === 'passkey') {
          try {
            await removeNativePasskey(passkeyNativeId(entry));
            await removePasskeyTombstones([passkeyNativeId(entry)]);
          } catch (error) {
            warn('Failed to remove the native passkey', error);
          }
        }
        return true;
      } catch (error) {
        console.warn('Failed to delete protected secret', error);
        setStatusMessage({
          tone: 'error',
          text: 'Delete failed. Please try again.',
        });
        return false;
      }
    },
    [
      clearPendingUndo,
      ensureAccess,
      markBackupDirty,
      removeAutofillEntry,
      setEntries,
      setTrashedEntries,
    ],
  );

  const restoreEntryFromTrash = useCallback(
    async (id: string, fromUndo: boolean): Promise<boolean> => {
      if (!ensureIndexLoaded()) {
        return false;
      }
      const trashed = trashedEntriesRef.current.find((item) => item.id === id);
      if (!trashed) {
        if (fromUndo) clearPendingUndo();
        return false;
      }
      const nextLabel = uniqueRestoredLabel(trashed.label, entriesRef.current);
      const patch: Partial<SecretSummary> = { deletedAt: undefined };
      if (nextLabel !== trashed.label) {
        patch.label = nextLabel;
      }
      await patchSecretMetadata([{ id, patch }]);
      if (trashed.kind === 'passkey') {
        await removePasskeyTombstones([passkeyNativeId(trashed)]);
      }
      const latest = trashedEntriesRef.current.find((item) => item.id === id) ?? trashed;
      const restored: SecretSummary = { ...latest, label: nextLabel };
      delete restored.deletedAt;

      setTrashedEntries((current) => current.filter((item) => item.id !== id));
      setEntries((current) => [
        restored,
        ...current.filter((entry) => entry.id !== id),
      ]);
      if (fromUndo || pendingUndoRef.current?.id === id) {
        clearPendingUndo();
      }
      setStatusMessage({
        tone: 'success',
        text: `Restored “${restored.label}”.`,
      });
      markBackupDirty();

      if (settingsRef.current.autofillEnabled) {
        if (restored.kind === 'passkey') {
          const secret = await loadProtectedSecretValue(id);
          if (secret) {
            const native = entryToNativePasskey(restored, secret);
            if (native) {
              try {
                await upsertNativePasskeys([native]);
              } catch (error) {
                warn('Failed to restore the native passkey', error);
              }
            }
          }
        } else if (mirrorsToAutofill(restored)) {
          const [secret, totp] = await Promise.all([
            loadProtectedSecretValue(id),
            restored.hasTotp ? loadTotpUri(id) : Promise.resolve(null),
          ]);
          if (secret !== null) {
            await syncAutofillEntry(restored, secret, totp);
          }
        }
      }
      return true;
    },
    [
      clearPendingUndo,
      ensureIndexLoaded,
      markBackupDirty,
      setEntries,
      setTrashedEntries,
      syncAutofillEntry,
    ],
  );

  const undoDelete = useCallback(async () => {
    const pending = pendingUndoRef.current;
    if (!pending || undoInFlightRef.current) {
      return;
    }
    // A double tap must not restore (and mirror to autofill) the entry twice.
    undoInFlightRef.current = true;
    try {
      await restoreEntryFromTrash(pending.id, true);
    } catch (error) {
      console.warn('Failed to undo deletion', error);
      setStatusMessage({
        tone: 'error',
        text: 'Undo failed. Please try again.',
      });
    } finally {
      undoInFlightRef.current = false;
    }
  }, [restoreEntryFromTrash]);

  const restoreDeletedSecret = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        return await restoreEntryFromTrash(id, false);
      } catch (error) {
        console.warn('Failed to restore secret from trash', error);
        setStatusMessage({
          tone: 'error',
          text: 'Could not restore that entry. Please try again.',
        });
        return false;
      }
    },
    [restoreEntryFromTrash],
  );

  const permanentlyDeleteSecret = useCallback(
    async (id: string): Promise<boolean> => {
      if (!ensureIndexLoaded()) {
        return false;
      }
      const existing =
        trashedEntriesRef.current.find((item) => item.id === id) ??
        entriesRef.current.find((item) => item.id === id);
      if (!existing) {
        return false;
      }
      const didAuthenticate = await ensureAccess(
        'Authenticate to permanently delete this secret',
      );
      if (!didAuthenticate) {
        return false;
      }
      const target =
        trashedEntriesRef.current.find((item) => item.id === id) ??
        entriesRef.current.find((item) => item.id === id);
      if (!target) {
        return false;
      }
      try {
        if (target.kind === 'passkey') {
          await addPasskeyTombstone({
            id: passkeyNativeId(target),
            credentialId: passkeyCredentialId(target),
          });
        }
        await deleteSecretEntry(id);
        setTrashedEntries((current) => current.filter((item) => item.id !== id));
        setEntries((current) => current.filter((item) => item.id !== id));
        if (pendingUndoRef.current?.id === id) {
          clearPendingUndo();
        }
        markBackupDirty();
        await removeAutofillEntry(id);
        if (target.kind === 'passkey') {
          await removeNativePasskey(passkeyNativeId(target)).then(
            () => removePasskeyTombstones([passkeyNativeId(target)]),
            () => undefined,
          );
        }
        setStatusMessage({ tone: 'success', text: 'Permanently deleted.' });
        return true;
      } catch (error) {
        console.warn('Failed to permanently delete secret', error);
        setStatusMessage({
          tone: 'error',
          text: 'Permanent delete failed. Please try again.',
        });
        return false;
      }
    },
    [
      clearPendingUndo,
      ensureAccess,
      ensureIndexLoaded,
      markBackupDirty,
      removeAutofillEntry,
      setEntries,
      setTrashedEntries,
    ],
  );

  const emptyTrash = useCallback(async (): Promise<boolean> => {
    if (!ensureIndexLoaded()) {
      return false;
    }
    if (trashedEntriesRef.current.length === 0) {
      return true;
    }
    const didAuthenticate = await ensureStrongAccess(
      'Authenticate to empty Recently Deleted',
    );
    if (!didAuthenticate) {
      return false;
    }
    const targets = [...trashedEntriesRef.current];
    if (targets.length === 0) {
      return true;
    }

    const deletedIds = new Set<string>();
    let failed = 0;
    for (const target of targets) {
      try {
        if (target.kind === 'passkey') {
          await addPasskeyTombstone({
            id: passkeyNativeId(target),
            credentialId: passkeyCredentialId(target),
          });
        }
        await deleteSecretEntry(target.id);
        deletedIds.add(target.id);
        if (target.kind === 'passkey') {
          await removeNativePasskey(passkeyNativeId(target)).then(
            () => removePasskeyTombstones([passkeyNativeId(target)]),
            () => undefined,
          );
        }
      } catch (error) {
        failed += 1;
        warn('Failed to permanently delete trashed entry', error);
      }
    }

    if (deletedIds.size > 0) {
      setTrashedEntries((current) =>
        current.filter((item) => !deletedIds.has(item.id)),
      );
      if (pendingUndoRef.current && deletedIds.has(pendingUndoRef.current.id)) {
        clearPendingUndo();
      }
      markBackupDirty();
    }

    if (failed > 0) {
      setStatusMessage({
        tone: 'error',
        text: `${failed} ${failed === 1 ? 'item' : 'items'} could not be deleted. Please try again.`,
      });
      return false;
    }
    setStatusMessage({ tone: 'success', text: 'Recently Deleted emptied.' });
    return true;
  }, [
    clearPendingUndo,
    ensureIndexLoaded,
    ensureStrongAccess,
    markBackupDirty,
    setTrashedEntries,
  ]);

  const batchUpdateEntries = useCallback(
    async (
      ids: readonly string[],
      patch: { collection?: string; addTags?: string[] },
    ): Promise<boolean> => {
      if (!ensureIndexLoaded()) {
        return false;
      }
      const uniqueIds = new Set(ids);
      const targets = entriesRef.current.filter((entry) => uniqueIds.has(entry.id));
      if (targets.length === 0) {
        return false;
      }
      const hasCollection =
        Object.prototype.hasOwnProperty.call(patch, 'collection') &&
        patch.collection !== undefined;
      const nextCollection = hasCollection
        ? patch.collection!.trim().replace(/\s+/g, ' ') || undefined
        : undefined;
      const normalizedAddTags = Array.isArray(patch.addTags)
        ? Array.from(
            new Set(
              patch.addTags
                .map((tag) => tag.trim().toLowerCase())
                .filter(Boolean),
            ),
          )
        : [];
      if (!hasCollection && normalizedAddTags.length === 0) {
        return false;
      }

      const now = new Date().toISOString();
      const patches: MetadataPatch[] = targets.map((entry) => {
        const next: Partial<SecretSummary> = { updatedAt: now };
        if (hasCollection) {
          next.collection = nextCollection;
        }
        if (normalizedAddTags.length > 0) {
          next.tags = Array.from(
            new Set([...entry.tags, ...normalizedAddTags]),
          ).sort((a, b) => a.localeCompare(b));
        }
        return { id: entry.id, patch: next };
      });

      try {
        await patchSecretMetadata(patches);
        applyPatchesToState(patches);
        markBackupDirty();
        setStatusMessage({
          tone: 'success',
          text: `Updated ${patches.length} ${patches.length === 1 ? 'entry' : 'entries'}.`,
        });
        return true;
      } catch (error) {
        warn('Batch update failed', error);
        setStatusMessage({
          tone: 'error',
          text: 'Could not update the selected entries. Please try again.',
        });
        return false;
      }
    },
    [applyPatchesToState, ensureIndexLoaded, markBackupDirty],
  );

  const batchDeleteEntries = useCallback(
    async (ids: readonly string[]): Promise<number> => {
      if (!ensureIndexLoaded()) {
        return 0;
      }
      const uniqueIds = new Set(ids);
      if (entriesRef.current.every((entry) => !uniqueIds.has(entry.id))) {
        return 0;
      }
      const didAuthenticate = await ensureAccess(
        'Authenticate to delete selected items',
      );
      if (!didAuthenticate) {
        return 0;
      }
      const targets = entriesRef.current.filter((entry) => uniqueIds.has(entry.id));
      if (targets.length === 0) {
        return 0;
      }

      const passkeys = targets.filter((entry) => entry.kind === 'passkey');
      try {
        for (const pkEntry of passkeys) {
          await addPasskeyTombstone({
            id: passkeyNativeId(pkEntry),
            credentialId: passkeyCredentialId(pkEntry),
          });
        }
        const now = new Date().toISOString();
        const patches: MetadataPatch[] = targets.map((entry) => ({
          id: entry.id,
          patch: { deletedAt: now, pinned: false },
        }));
        try {
          await patchSecretMetadata(patches);
        } catch (error) {
          for (const pkEntry of passkeys) {
            await removePasskeyTombstones([passkeyNativeId(pkEntry)]).catch(
              () => undefined,
            );
          }
          throw error;
        }

        const movedIds = new Set(targets.map((entry) => entry.id));
        const movedTrashed = targets.map((entry) => ({
          ...(entriesRef.current.find((item) => item.id === entry.id) ?? entry),
          pinned: false,
          deletedAt: now,
        }));
        setEntries((current) =>
          current.filter((item) => !movedIds.has(item.id)),
        );
        setTrashedEntries((current) => [
          ...movedTrashed,
          ...current.filter((item) => !movedIds.has(item.id)),
        ]);
        if (pendingUndoRef.current && movedIds.has(pendingUndoRef.current.id)) {
          clearPendingUndo();
        }
        markBackupDirty();

        for (const target of targets) {
          await removeAutofillEntry(target.id);
          if (target.kind === 'passkey') {
            await removeNativePasskey(passkeyNativeId(target)).then(
              () => removePasskeyTombstones([passkeyNativeId(target)]),
              () => undefined,
            );
          }
        }
        setStatusMessage({
          tone: 'success',
          text: `Moved ${targets.length} ${targets.length === 1 ? 'item' : 'items'} to Recently Deleted.`,
        });
        return targets.length;
      } catch (error) {
        warn('Batch delete failed', error);
        setStatusMessage({
          tone: 'error',
          text: 'Could not delete the selected entries. Please try again.',
        });
        return 0;
      }
    },
    [
      clearPendingUndo,
      ensureAccess,
      ensureIndexLoaded,
      markBackupDirty,
      removeAutofillEntry,
      setEntries,
      setTrashedEntries,
    ],
  );

  const loadDraftForEditing = useCallback(
    async (entry: SecretSummary): Promise<SecretDraft | null> => {
      if (entry.kind === 'passkey') {
        // No auth and no key: only label, folder, tags and notes are editable.
        return {
          ...createEmptyDraft('passkey'),
          id: entry.id,
          createdAt: entry.createdAt,
          label: entry.label,
          notes: entry.notes ?? '',
          tags: entry.tags.join(', '),
          collection: entry.collection ?? '',
          username: entry.username ?? '',
          fields: entry.fields ?? [],
        };
      }
      let bundle: Awaited<ReturnType<typeof revealSecretBundle>>;
      try {
        // Strict: saving a draft that is missing what couldn't be read would delete it.
        bundle = await revealSecretBundle(entry.id, { strict: true });
      } catch (error) {
        warn('Failed to read an entry for editing', error);
        setStatusMessage({
          tone: 'error',
          text: 'Part of this entry couldn’t be read, so it can’t be edited right now. Nothing was changed. Please try again.',
        });
        return null;
      }
      if (!bundle) {
        return null;
      }

      const kind = resolveEntryKind(entry);
      const base = createEmptyDraft(kind);
      const merge = (
        template: EntryField[],
        saved: EntryField[] | undefined,
      ): EntryField[] => {
        const result = template.map((field) => {
          const match = saved?.find((item) => item.key === field.key);
          return match && match.value !== ''
            ? { ...field, value: match.value }
            : field;
        });
        // Preserve fields that are no longer part of the template.
        for (const item of saved ?? []) {
          if (!result.some((field) => field.key === item.key)) {
            result.push(item);
          }
        }
        return result;
      };

      return {
        id: entry.id,
        createdAt: entry.createdAt,
        label: entry.label,
        secret: bundle.secret,
        notes: entry.notes ?? '',
        tags: entry.tags.join(', '),
        collection: entry.collection ?? '',
        username: entry.username ?? '',
        websites: (entry.websites ?? []).join(', '),
        appCerts: entry.appCerts,
        kind,
        fields: merge(base.fields, entry.fields),
        secretFields: merge(base.secretFields, bundle.secretFields),
        totp: bundle.totp ?? '',
      };
    },
    [revealSecretBundle],
  );

  const togglePinned = useCallback(
    async (entry: SecretSummary) => {
      try {
        const current =
          entriesRef.current.find((item) => item.id === entry.id) ?? entry;
        const pinned = !current.pinned;
        await patchSecretMetadata([{ id: entry.id, patch: { pinned } }]);
        setEntries((list) =>
          list.map((item) => (item.id === entry.id ? { ...item, pinned } : item)),
        );
        // Say what pinning does: the icon alone doesn't explain it.
        setStatusMessage({
          tone: 'success',
          text: pinned ? 'Pinned to the top of your vault.' : 'Removed from Pinned.',
        });
        return true;
      } catch (error) {
        console.warn('Failed to update pinned state', error);
        setStatusMessage({
          tone: 'error',
          text: 'Pin update failed. Please try again.',
        });
        return false;
      }
    },
    [setEntries],
  );


  /** Drops the "New" marker of an autofill-saved login. Metadata only: no auth, not a data change. */
  const markEntryReviewed = useCallback(
    async (id: string) => {
      if (!entriesRef.current.some((entry) => entry.id === id && entry.needsReview)) return;
      const patch = { needsReview: undefined };
      applyPatchesToState([{ id, patch }]);
      try {
        await patchSecretMetadata([{ id, patch }]);
      } catch (error) {
        warn('Failed to clear the review marker', error);
      }
    },
    [applyPatchesToState],
  );


  return {
    saveDraft,
    deleteSecret,
    undoDelete,
    restoreDeletedSecret,
    permanentlyDeleteSecret,
    emptyTrash,
    batchUpdateEntries,
    batchDeleteEntries,
    loadDraftForEditing,
    togglePinned,
    markEntryReviewed,
  };
}
