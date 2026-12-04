import { useCallback, useRef } from 'react';
import { upsertAutofillCredentials } from '../../../modules/vault-autofill';
import type * as ImportModule from '../../import';
import { saveSecretEntries } from '../../storage/vaultStorage';
import { createSecretEntry, toSecretSummary } from '../vaultHelpers';
import { mirrorsToAutofill, warn } from './helpers';
import { deleteBackupFileIfLoaded, loadBackupModule, loadImportModule } from './lazyModules';
import type { VaultCore } from './types';

/**
 * The parsed import file (plaintext passwords). Only ever lives in this ref, never in
 * screen state; dropped on commit, cancel, screen blur/unmount and lock. Called before
 * `lockNow` is defined, which discards it.
 */
export function useImportPreview() {
  /** Parsed import file (plaintext passwords). Only ever lives here, never in screen state. */
  const pendingImportRef = useRef<{
    /** null while the user still has to choose the source of an unrecognised file. */
    parsed: ImportModule.ParsedImport | null;
    uri: string;
  } | null>(null);

  /** Bumped on every discard (lock, cancel, blur): a read that started earlier must drop its result. */
  const discardGenerationRef = useRef(0);

  const discardImportPreview = useCallback(async () => {
    discardGenerationRef.current += 1;
    const pending = pendingImportRef.current;
    pendingImportRef.current = null;
    if (pending) {
      // The picker's cache copy of the plaintext export; the original is the user's to delete.
      await deleteBackupFileIfLoaded(pending.uri);
    }
  }, []);

  return { pendingImportRef, discardImportPreview, discardGenerationRef };
}

/** Import from other password managers: preview, then one device-auth-gated commit. */
export function useImportActions(
  {
    entriesRef,
    settingsRef,
    setEntries,
    setStatusMessage,
    markBackupDirty,
    ensureStrongAccess,
    ensureIndexLoaded,
    sessionLockedRef,
  }: Pick<
    VaultCore,
    | 'entriesRef'
    | 'settingsRef'
    | 'setEntries'
    | 'setStatusMessage'
    | 'markBackupDirty'
    | 'ensureStrongAccess'
    | 'ensureIndexLoaded'
    | 'sessionLockedRef'
  >,
  { pendingImportRef, discardImportPreview, discardGenerationRef }: ReturnType<typeof useImportPreview>,
) {

  const previewImport = useCallback(
    async (
      fileUri: string,
      source?: ImportModule.ImportSource,
    ): Promise<ImportModule.ImportPreview | null> => {
      const backup = loadBackupModule();
      const importer = loadImportModule();
      pendingImportRef.current = null;
      const generation = discardGenerationRef.current;
      /** Locked, cancelled or left the screen while the file was being read. */
      const superseded = () =>
        discardGenerationRef.current !== generation || sessionLockedRef.current;
      try {
        const text = await backup.readBackupFile(fileUri);
        if (superseded()) {
          // Nothing kept: not the parsed passwords, not the plaintext cache copy.
          await backup.deleteBackupFile(fileUri);
          return null;
        }
        const parsed = importer.parseImportText(text, source);
        pendingImportRef.current = { parsed, uri: fileUri };
        const plan = importer.planImport(parsed, entriesRef.current);
        return importer.buildPreview(parsed, plan);
      } catch (error) {
        if (superseded()) {
          pendingImportRef.current = null;
          await backup.deleteBackupFile(fileUri);
          return null;
        }
        if (error instanceof importer.ImportError) {
          if (error.code === 'unrecognized' && !source) {
            // Ask the user to pick the source (detection failed).
            pendingImportRef.current = { parsed: null, uri: fileUri };
            return importer.emptyPreview();
          }
          setStatusMessage({ tone: 'error', text: error.message });
        } else {
          warn('Failed to read import file', error);
          setStatusMessage({ tone: 'error', text: 'Could not read that file.' });
        }
        await backup.deleteBackupFile(fileUri);
        return null;
      }
    },
    [],
  );

  const runImportCommit = useCallback(async (): Promise<ImportModule.ImportSummary | null> => {
    const pending = pendingImportRef.current;
    if (!pending?.parsed) {
      return null;
    }
    const parsed = pending.parsed;
    const importer = loadImportModule();
    if (!ensureIndexLoaded()) {
      return null;
    }
    const didAuthenticate = await ensureStrongAccess('Confirm to import passwords');
    if (!didAuthenticate) {
      return null;
    }
    if (pendingImportRef.current !== pending) {
      return null;
    }
    try {
      // Re-plan against the vault as it is now (duplicates, unique names).
      const plan = importer.planImport(parsed, entriesRef.current);
      const toSave = plan.toSave.map(({ draft, pinned }) => createSecretEntry(draft, pinned));
      // One index write and one list update for the whole import.
      await saveSecretEntries(toSave);
      const summaries = toSave.map(toSecretSummary);
      const savedIds = new Set(summaries.map((summary) => summary.id));
      setEntries((current) => [
        ...summaries,
        ...current.filter((entry) => !savedIds.has(entry.id)),
      ]);
      if (settingsRef.current.autofillEnabled) {
        try {
          await upsertAutofillCredentials(
            toSave.filter(mirrorsToAutofill).map((item) => ({
              id: item.id,
              label: item.label,
              username: item.username ?? '',
              password: item.secret,
              websites: item.websites ?? [],
              ...(item.appCerts ? { appCerts: item.appCerts } : {}),
              ...(item.totp ? { totp: item.totp } : {}),
            })),
          );
        } catch (error) {
          warn('Failed to sync imported logins to autofill', error);
        }
      }
      toSave.length = 0;
      if (plan.toSave.length > 0) markBackupDirty();
      const preview = importer.buildPreview(parsed, plan);
      await discardImportPreview();
      setStatusMessage({
        tone: 'success',
        text: `Imported ${plan.toSave.length} ${plan.toSave.length === 1 ? 'entry' : 'entries'}.`,
      });
      return {
        source: parsed.source,
        imported: plan.toSave.length,
        logins: plan.logins,
        notes: plan.notes,
        cards: plan.cards,
        sshKeys: plan.sshKeys,
        banks: plan.banks,
        duplicates: plan.duplicates,
        skippedTotal: preview.skippedTotal,
        renamed: plan.renamed,
      };
    } catch (error) {
      warn('Failed to import entries', error);
      setStatusMessage({ tone: 'error', text: 'Could not save the imported entries.' });
      return null;
    }
  }, [discardImportPreview, ensureIndexLoaded, ensureStrongAccess, markBackupDirty, setEntries]);

  const importCommitInFlightRef = useRef(false);
  const commitImport = useCallback(async (): Promise<ImportModule.ImportSummary | null> => {
    // A double tap must not run two auth prompts and two saves for one file.
    if (importCommitInFlightRef.current) {
      return null;
    }
    importCommitInFlightRef.current = true;
    try {
      return await runImportCommit();
    } finally {
      importCommitInFlightRef.current = false;
    }
  }, [runImportCommit]);


  return { previewImport, commitImport };
}
