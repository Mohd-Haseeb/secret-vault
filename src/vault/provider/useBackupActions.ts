import Constants from 'expo-constants';
import { useCallback, useEffect, useRef } from 'react';
import {
  upsertAutofillCredentials,
  upsertNativePasskeys,
  type NativePasskey,
} from '../../../modules/vault-autofill';
import type * as BackupModule from '../../backup';
import { clearOldExports, EXPORT_KEEP_MS } from '../../storage/attachmentCleanup';
import { loadHandledChangeIds } from '../../storage/handledChangesStorage';
import { removePasskeyTombstones } from '../../storage/passkeyTombstones';
import { MAX_HISTORY_ITEMS, saveSecretEntries } from '../../storage/vaultStorage';
import type { BackupImportResult } from '../../types';
import { readEntriesForBackup } from '../backupRead';
import { entryToNativePasskey, passkeyNativeId } from '../passkeys';
import { normalizeWebsites, toSecretSummary } from '../vaultHelpers';
import type * as RestoreModule from '../restoreAttachments';
import { mirrorsToAutofill, warn } from './helpers';
import { loadBackupModule } from './lazyModules';
import type { VaultCore } from './types';

/** " 2 attached files couldn’t be restored." after the import count; '' when all made it. */
function leftOutNote(failed: number, overLimit: number, entriesDamaged: number): string {
  const files = (n: number) => `${n} attached ${n === 1 ? 'file' : 'files'}`;
  const parts: string[] = [];
  if (entriesDamaged > 0) {
    parts.push(
      ` ${entriesDamaged} ${entriesDamaged === 1 ? 'entry is' : 'entries are'} damaged in the backup and couldn’t be restored.`,
    );
  }
  if (failed > 0) parts.push(` ${files(failed)} couldn’t be restored.`);
  if (overLimit > 0) {
    parts.push(` ${files(overLimit)} didn’t fit in the 20 MB limit for all files.`);
  }
  return parts.join('');
}

function openErrorText(code: BackupModule.BackupErrorCode | null): string {
  switch (code) {
    case 'wrong-password':
      return 'Wrong password or damaged backup';
    case 'unsupported-version':
      return 'This backup was made by a newer version of Secret Vault.';
    case 'empty-file':
      return 'That file is empty, so it never finished copying. Try another copy of the backup.';
    case 'incomplete-file':
      return 'Part of that backup is missing, so it never finished copying. Try another copy of it.';
    case 'cannot-open':
      return 'This phone couldn’t open the backup. Your password may still be right, so try again.';
    default:
      return 'That file isn’t a Secret Vault backup.';
  }
}

/** Manual encrypted export / restore (the automatic backups live in useAutoBackup). */
export function useBackupActions({
  entriesRef,
  trashedEntriesRef,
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
  | 'trashedEntriesRef'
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
          const others = read.unreadable - 1;
          const which = `“${read.firstUnreadable}”${others > 0 ? ` and ${others} more` : ''}`;
          const advice = read.fileFailed
            ? 'If a file on an entry won’t open, remove it, then try again.'
            : 'Please try again.';
          setStatusMessage({
            tone: 'error',
            text: `${which} couldn’t be read, so no backup was created. ${advice}`,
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
        const { attachments } = read;
        const text =
          options?.kdf === 'argon2id'
            ? await backup.encryptBackup(plaintext, password, {
                kdf: 'argon2id',
                ...(attachments ? { attachments } : {}),
              })
            : attachments
              ? await backup.encryptBackup(plaintext, password, { attachments })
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
      otherPassword?: string,
    ): Promise<BackupImportResult | null> => {
      const backup = loadBackupModule();
      // Merging plans against the vault; an unreadable one would duplicate everything.
      if (!ensureIndexLoaded()) {
        return null;
      }
      let plaintext = '';
      try {
        const text = await backup.readBackupFile(fileUri);
        let file: BackupModule.BackupFile;
        try {
          try {
            ({ plaintext, file } = await backup.openBackup(text, password));
          } catch (error) {
            const wrong = error instanceof backup.BackupError && error.code === 'wrong-password';
            if (!wrong || !otherPassword) throw error;
            ({ plaintext, file } = await backup.openBackup(text, otherPassword));
          }
        } catch (error) {
          const code = error instanceof backup.BackupError ? error.code : null;
          // The reason and the size tell a cut-off file from a wrong password; nothing secret.
          warn('Failed to open a backup', `${code ?? 'unknown'}, ${text.length} characters`);
          setStatusMessage({ tone: 'error', text: openErrorText(code) });
          return null;
        }

        const payload = backup.parseBackupPayload(plaintext);
        if (!payload) {
          setStatusMessage({
            tone: 'error',
            text: 'The password is right, but nothing in that backup can be read.',
          });
          return null;
        }

        const plan = backup.planBackupMerge(entriesRef.current, payload.entries);
        // Files first: ciphertext and keys, then the metadata with the entries below.
        let files: Awaited<ReturnType<typeof RestoreModule.restoreAttachments>> | null = null;
        if (plan.toWrite.some((item) => item.attachments)) {
          try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const restore = require('../restoreAttachments') as typeof RestoreModule;
            files = await restore.restoreAttachments(
              plan.toWrite,
              file,
              entriesRef.current,
              trashedEntriesRef.current,
            );
          } catch (error) {
            warn('Failed to restore attached files', error);
            setStatusMessage({
              tone: 'error',
              text: 'Couldn’t save the attached files, so nothing was imported. Free up some space and try again.',
            });
            return null;
          }
        }
        const toSave = plan.toWrite.map((item) => {
          const websites = item.summary.websites;
          const { deletedAt: _deletedAt, needsReview: _needsReview, ...summary } = item.summary;
          // The index flags describe what is stored, so derive them from the restored values
          // rather than trusting the file's summary (an old or edited file could disagree).
          const secretFieldKeys = item.secretFields
            .filter((field) => field.value.length > 0)
            .map((field) => field.key);
          const historyCount = Math.min(item.history.length, MAX_HISTORY_ITEMS);
          // An entry replacing one in Recently deleted keeps the files it already had.
          const attachments =
            files?.byEntry.get(summary.id) ??
            trashedEntriesRef.current.find((entry) => entry.id === summary.id)?.attachments;
          return {
            ...summary,
            ...(attachments ? { attachments } : {}),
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
        await saveSecretEntries(toSave, { replaceAttachments: true });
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

        const filesFailed = files?.failed ?? 0;
        const filesOverLimit = files?.overLimit ?? 0;
        const entriesDamaged = payload.damagedEntries ?? 0;
        const note = leftOutNote(filesFailed, filesOverLimit, entriesDamaged);
        setStatusMessage({
          tone: note ? 'error' : 'success',
          text: `Imported ${plan.toWrite.length} ${plan.toWrite.length === 1 ? 'entry' : 'entries'}.${note}`,
        });
        return {
          imported: plan.toWrite.length,
          skippedExisting: plan.skippedExisting,
          renamed: plan.renamed,
          filesFailed,
          filesOverLimit,
          ...(entriesDamaged > 0 ? { entriesDamaged } : {}),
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


  const sharedCleanupRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (sharedCleanupRef.current) clearTimeout(sharedCleanupRef.current);
    },
    [],
  );
  const discardExportedBackup = useCallback(
    async (fileUri: string, options?: { afterSharing?: boolean }) => {
      if (options?.afterSharing) {
        // If the app is closed first, the next launch or export removes the file.
        if (sharedCleanupRef.current) clearTimeout(sharedCleanupRef.current);
        sharedCleanupRef.current = setTimeout(() => {
          sharedCleanupRef.current = null;
          void clearOldExports();
        }, EXPORT_KEEP_MS);
        return;
      }
      const backup = loadBackupModule();
      await backup.deleteBackupFile(fileUri);
    },
    [],
  );


  return { exportBackup, importBackup, discardExportedBackup };
}
