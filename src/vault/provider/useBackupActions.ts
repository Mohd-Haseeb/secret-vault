import Constants from 'expo-constants';
import { useCallback } from 'react';
import {
  upsertAutofillCredentials,
  upsertNativePasskeys,
  type NativePasskey,
} from '../../../modules/vault-autofill';
import type * as BackupModule from '../../backup';
import { loadHandledChangeIds } from '../../storage/handledChangesStorage';
import { removePasskeyTombstones } from '../../storage/passkeyTombstones';
import { MAX_HISTORY_ITEMS, saveSecretEntries } from '../../storage/vaultStorage';
import type { BackupImportResult } from '../../types';
import { readEntriesForBackup } from '../backupRead';
import { entryToNativePasskey, passkeyNativeId } from '../passkeys';
import { normalizeWebsites, toSecretSummary } from '../vaultHelpers';
import { mirrorsToAutofill, warn } from './helpers';
import { loadBackupModule } from './lazyModules';
import type { VaultCore } from './types';

/** Manual encrypted export / restore (the automatic backups live in useAutoBackup). */
export function useBackupActions({
  entriesRef,
  settingsRef,
  setEntries,
  setTrashedEntries,
  setStatusMessage,
  markBackupDirty,
  ensureStrongAccess,
  ensureIndexLoaded,
}: Pick<
  VaultCore,
  | 'entriesRef'
  | 'settingsRef'
  | 'setEntries'
  | 'setTrashedEntries'
  | 'setStatusMessage'
  | 'markBackupDirty'
  | 'ensureStrongAccess'
  | 'ensureIndexLoaded'
>) {

  const exportBackup = useCallback(
    async (password: string, options?: { kdf?: 'pbkdf2' | 'argon2id' }) => {
      const backup = loadBackupModule();
      if (password.length < backup.MIN_BACKUP_PASSWORD_LENGTH) {
        setStatusMessage({
          tone: 'error',
          text: `Use a backup password of at least ${backup.MIN_BACKUP_PASSWORD_LENGTH} characters.`,
        });
        return null;
      }
      if (!ensureIndexLoaded()) {
        return null;
      }
      if (entriesRef.current.length === 0) {
        setStatusMessage({
          tone: 'info',
          text: 'Your vault is empty, so there is nothing to back up yet.',
        });
        return null;
      }

      const didAuthenticate = await ensureStrongAccess(
        'Authenticate to export an encrypted backup',
      );
      if (!didAuthenticate) {
        return null;
      }

      type PayloadEntry = Parameters<typeof BackupModule.buildBackupPayload>[0][number];
      let payloadEntries: PayloadEntry[] = [];
      let plaintext = '';
      try {
        // Strict and all-or-nothing (same rule as automatic backups): a backup
        // the user may restore from after wiping the phone must never silently
        // miss a value it couldn't read.
        const read = await readEntriesForBackup(entriesRef.current, (error) =>
          warn('Failed to read an entry for backup', error),
        );
        if (!read.ok) {
          const { unreadable } = read;
          setStatusMessage({
            tone: 'error',
            text: `${unreadable} ${unreadable === 1 ? 'entry' : 'entries'} couldn’t be read, so no backup was created. Please try again.`,
          });
          return null;
        }
        payloadEntries = read.entries;
        if (payloadEntries.length === 0) {
          setStatusMessage({
            tone: 'info',
            text: 'Your vault is empty, so there is nothing to back up yet.',
          });
          return null;
        }
        plaintext = JSON.stringify(
          backup.buildBackupPayload(
            payloadEntries,
            Constants.expoConfig?.version ?? 'unknown',
            new Date(),
            await loadHandledChangeIds(),
          ),
        );
        const text =
          options?.kdf === 'argon2id'
            ? await backup.encryptBackup(plaintext, password, { kdf: 'argon2id' })
            : await backup.encryptBackup(plaintext, password);
        const now = new Date();
        const uri = await backup.writeBackupFile(backup.backupFileName(now), text);
        setStatusMessage({ tone: 'success', text: 'Encrypted backup created.' });
        return uri;
      } catch (error) {
        warn('Failed to export backup', error);
        setStatusMessage({
          tone: 'error',
          text: 'Could not create the backup. Please try again.',
        });
        return null;
      } finally {
        payloadEntries.length = 0;
        payloadEntries = [];
        plaintext = '';
      }
    },
    [ensureIndexLoaded, ensureStrongAccess],
  );

  const importBackup = useCallback(
    async (
      fileUri: string,
      password: string,
    ): Promise<BackupImportResult | null> => {
      const backup = loadBackupModule();
      // Merging plans against the vault; an unreadable one would duplicate everything.
      if (!ensureIndexLoaded()) {
        return null;
      }
      let plaintext = '';
      try {
        const text = await backup.readBackupFile(fileUri);
        try {
          plaintext = await backup.decryptBackup(text, password);
        } catch (error) {
          const code = error instanceof backup.BackupError ? error.code : null;
          setStatusMessage({
            tone: 'error',
            text:
              code === 'wrong-password'
                ? 'Wrong password or damaged backup'
                : code === 'unsupported-version'
                  ? 'This backup was made by a newer version of Secret Vault.'
                  : 'That file isn’t a Secret Vault backup.',
          });
          return null;
        }

        const payload = backup.parseBackupPayload(plaintext);
        if (!payload) {
          setStatusMessage({
            tone: 'error',
            text: 'Wrong password or damaged backup',
          });
          return null;
        }

        const plan = backup.planBackupMerge(entriesRef.current, payload.entries);
        const toSave = plan.toWrite.map((item) => {
          const websites = item.summary.websites;
          const { deletedAt: _deletedAt, needsReview: _needsReview, ...summary } = item.summary;
          // The index flags describe what is stored, so derive them from the restored values
          // rather than trusting the file's summary (an old or edited file could disagree).
          const secretFieldKeys = item.secretFields
            .filter((field) => field.value.length > 0)
            .map((field) => field.key);
          const historyCount = Math.min(item.history.length, MAX_HISTORY_ITEMS);
          return {
            ...summary,
            hasTotp: item.totp ? true : undefined,
            codeOnly: summary.codeOnly && item.totp ? true : undefined,
            secretFieldKeys: secretFieldKeys.length > 0 ? secretFieldKeys : undefined,
            historyCount: historyCount > 0 ? historyCount : undefined,
            websites: websites ? normalizeWebsites(websites.join(' ')) : undefined,
            secret: item.secret,
            secretFields: item.secretFields,
            totp: item.totp,
            history: item.history,
          };
        });
        // One index write and one list update for the whole import.
        await saveSecretEntries(toSave);
        const restoredPasskeyIds = toSave
          .filter((item) => item.kind === 'passkey')
          .map((item) => passkeyNativeId(item));
        if (restoredPasskeyIds.length > 0) {
          await removePasskeyTombstones(restoredPasskeyIds);
        }
        const summaries = toSave.map(toSecretSummary);
        const savedIds = new Set(summaries.map((summary) => summary.id));
        setEntries((current) => [
          ...summaries,
          ...current.filter((entry) => !savedIds.has(entry.id)),
        ]);
        setTrashedEntries((current) => current.filter((entry) => !savedIds.has(entry.id)));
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
        if (settingsRef.current.autofillEnabled) {
          try {
            const natives = toSave
              .filter((item) => item.kind === 'passkey')
              .map((item) => entryToNativePasskey(item, item.secret))
              .filter((item): item is NativePasskey => item !== null);
            await upsertNativePasskeys(natives);
          } catch (error) {
            warn('Failed to sync restored passkeys to the sign-in sheet', error);
          }
        }
        toSave.length = 0;
        if (plan.toWrite.length > 0) markBackupDirty();

        setStatusMessage({
          tone: 'success',
          text: `Imported ${plan.toWrite.length} ${plan.toWrite.length === 1 ? 'entry' : 'entries'}.`,
        });
        return {
          imported: plan.toWrite.length,
          skippedExisting: plan.skippedExisting,
          renamed: plan.renamed,
        };
      } catch (error) {
        warn('Failed to import backup', error);
        setStatusMessage({
          tone: 'error',
          text: 'Could not read that backup file.',
        });
        return null;
      } finally {
        plaintext = '';
      }
    },
    [ensureIndexLoaded, markBackupDirty, setEntries, setTrashedEntries],
  );


  const discardExportedBackup = useCallback(async (fileUri: string) => {
    const backup = loadBackupModule();
    await backup.deleteBackupFile(fileUri);
  }, []);


  return { exportBackup, importBackup, discardExportedBackup };
}
