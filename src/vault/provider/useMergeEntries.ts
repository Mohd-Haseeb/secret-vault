import { useCallback, useRef } from 'react';
import {
  deleteSecretEntry,
  loadAttachmentKeys,
  loadPasswordHistory as loadStoredHistory,
  loadProtectedSecretValue,
  loadSecretFields,
  loadTotpUri,
  loadVaultIndex,
  saveAttachmentKeys,
  saveSecretEntries,
} from '../../storage/vaultStorage';
import type { AttachmentMeta, EntryField, SecretSummary } from '../../types';
import { mergeLogins, type LoginBundle } from '../duplicates';
import { mergeRecoveryCodes, RECOVERY_CODES_KEY } from '../recoveryCodes';
import { resolveEntryKind } from '../templates';
import { warn } from './helpers';
import type { VaultCore } from './types';
import type { useAutofillSync } from './useAutofillSync';

/**
 * mergeLogins keeps the first value of each hidden field, which would lose the other logins'
 * recovery codes: they are one list, so combine them (used anywhere stays used).
 */
function withAllRecoveryCodes(
  fields: EntryField[],
  bundles: readonly LoginBundle[],
): EntryField[] {
  const values = bundles.flatMap((bundle) =>
    bundle.secretFields.filter((field) => field.key === RECOVERY_CODES_KEY).map((field) => field.value),
  );
  if (values.length < 2) return fields;
  const value = mergeRecoveryCodes(values);
  return fields.map((field) => (field.key === RECOVERY_CODES_KEY ? { ...field, value } : field));
}

/** Every login's attached files, each once. Files are never dropped, even past the per-entry limit. */
function allAttachments(bundles: readonly LoginBundle[]): AttachmentMeta[] {
  const byId = new Map<string, AttachmentMeta>();
  for (const bundle of bundles) {
    for (const file of bundle.summary.attachments ?? []) byId.set(file.id, file);
  }
  return [...byId.values()];
}

/** Merging duplicate logins into one (always device auth, strict reads, save-before-delete). */
export function useMergeEntries(
  {
    entriesRef,
    setEntries,
    setStatusMessage,
    markBackupDirty,
    ensureStrongAccess,
    ensureIndexLoaded,
  }: Pick<
    VaultCore,
    | 'entriesRef'
    | 'setEntries'
    | 'setStatusMessage'
    | 'markBackupDirty'
    | 'ensureStrongAccess'
    | 'ensureIndexLoaded'
  >,
  {
    syncAutofillEntry,
    removeAutofillEntry,
  }: Pick<ReturnType<typeof useAutofillSync>, 'syncAutofillEntry' | 'removeAutofillEntry'>,
) {

  const mergeInFlightRef = useRef(false);
  /**
   * Merges duplicate logins into `keepId` (see mergeLogins in duplicates.ts). Always device auth.
   * Every value is read strictly first; any failed read aborts with nothing changed. The kept
   * entry is saved before the others are deleted, so a crash leaves duplicates, never a loss.
   * No undo banner: everything of the others lives on in the kept entry (other passwords in
   * its history).
   */
  const mergeEntries = useCallback(
    async (keepId: string, otherIds: readonly string[]) => {
      const ids = Array.from(new Set(otherIds)).filter((id) => id !== keepId);
      if (ids.length === 0 || mergeInFlightRef.current || !ensureIndexLoaded()) {
        return false;
      }
      mergeInFlightRef.current = true;
      try {
        const isMergeable = (item: SecretSummary | undefined): item is SecretSummary =>
          !!item && item.kind !== 'passkey' && resolveEntryKind(item) === 'login';
        const findAll = () => {
          const find = (id: string) => entriesRef.current.find((item) => item.id === id);
          const keep = find(keepId);
          const others = ids.map(find);
          return isMergeable(keep) && others.every(isMergeable)
            ? { keep, others: others as SecretSummary[] }
            : null;
        };
        const changed = () =>
          setStatusMessage({ tone: 'error', text: 'Those logins changed. Please try again.' });
        if (!findAll()) {
          changed();
          return false;
        }
        const didAuthenticate = await ensureStrongAccess('Authenticate to merge these logins');
        if (!didAuthenticate) {
          return false;
        }
        // The prompt can take a while (and a lock/refresh can run meanwhile): look again.
        const found = findAll();
        if (!found) {
          changed();
          return false;
        }
        const keepSummary = found.keep;
        const otherSummaries = found.others;
        const readBundle = async (summary: SecretSummary): Promise<LoginBundle> => {
          const [secret, secretFields, totp, history] = await Promise.all([
            loadProtectedSecretValue(summary.id, { strict: true }),
            loadSecretFields(summary.id, { strict: true }),
            summary.hasTotp ? loadTotpUri(summary.id, { strict: true }) : Promise.resolve(null),
            loadStoredHistory(summary.id, { strict: true }),
          ]);
          // A login with a saved password must have a readable value.
          if (secret === null && !summary.codeOnly) {
            throw new Error('A login value could not be read');
          }
          if (summary.hasTotp && !totp) {
            throw new Error('A 2FA secret could not be read');
          }
          return { summary, secret: secret ?? '', secretFields, totp, history };
        };
        let bundles: LoginBundle[];
        let fileKeys: Record<string, string> = {};
        try {
          const summaries = [keepSummary, ...otherSummaries];
          bundles = await Promise.all(summaries.map(readBundle));
          // Only files from the others need their keys moved.
          if (otherSummaries.some((summary) => summary.attachments?.length)) {
            const keys = await Promise.all(
              summaries.map((summary) => loadAttachmentKeys(summary.id, { strict: true })),
            );
            fileKeys = Object.assign({}, ...keys.reverse());
          }
        } catch (error) {
          warn('Failed to read logins for merging', error);
          setStatusMessage({
            tone: 'error',
            text: 'A login couldn’t be read, so nothing was merged. Please try again.',
          });
          return false;
        }
        const merged = mergeLogins(bundles[0], bundles.slice(1), new Date().toISOString());
        const secretFields = withAllRecoveryCodes(merged.secretFields, bundles);
        const attachments = allAttachments(bundles);
        if (attachments.length > 0) merged.summary.attachments = attachments;
        const toSave = {
          ...merged.summary,
          secret: merged.secret,
          secretFields,
          totp: merged.totp,
          history: merged.history,
        };
        // Keys before the metadata that needs them; the others are deleted only afterwards.
        if (Object.keys(fileKeys).length > 0) await saveAttachmentKeys(keepId, fileKeys);
        await saveSecretEntries([toSave], { replaceAttachments: true });
        const deleted: string[] = [];
        let deleteFailed = false;
        for (const id of ids) {
          try {
            await deleteSecretEntry(id);
            deleted.push(id);
          } catch (error) {
            deleteFailed = true;
            warn('Failed to delete a merged login', error);
          }
        }
        // The kept entry is saved either way: state, backups and autofill follow storage.
        const removed = new Set(deleted);
        let summary = merged.summary;
        try {
          // Storage normalises (tags sorted, certs checked): show exactly what it holds.
          const reloaded = await loadVaultIndex();
          summary = reloaded.entries.find((item) => item.id === keepId) ?? summary;
          setEntries(() => reloaded.entries);
        } catch {
          const local = { ...summary, tags: [...(summary.tags ?? [])].sort() };
          summary = local;
          setEntries((current) => [
            local,
            ...current.filter((item) => item.id !== keepId && !removed.has(item.id)),
          ]);
        }
        markBackupDirty();
        for (const id of deleted) {
          await removeAutofillEntry(id);
        }
        await syncAutofillEntry(summary, merged.secret, merged.totp);
        if (deleteFailed) {
          setStatusMessage({
            tone: 'error',
            text: `Merged, but ${ids.length - deleted.length} duplicate ${ids.length - deleted.length === 1 ? 'login' : 'logins'} couldn’t be removed. Delete them manually.`,
          });
          return false;
        }
        setStatusMessage({
          tone: 'success',
          text:
            merged.droppedPasswords > 0
              ? `Merged ${ids.length + 1} logins. ${merged.droppedPasswords} older ${merged.droppedPasswords === 1 ? 'password' : 'passwords'} didn’t fit in the history.`
              : `Merged ${ids.length + 1} logins.`,
        });
        return true;
      } catch (error) {
        warn('Failed to merge logins', error);
        setStatusMessage({ tone: 'error', text: 'Merge failed. Please try again.' });
        return false;
      } finally {
        mergeInFlightRef.current = false;
      }
    },
    [ensureIndexLoaded, ensureStrongAccess, markBackupDirty, removeAutofillEntry, setEntries, syncAutofillEntry],
  );


  return { mergeEntries };
}
