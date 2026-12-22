import { useCallback, useEffect, useRef } from 'react';
import {
  clearOldExports,
  clearOpenedAttachments,
  clearPickedCopies,
} from '../../storage/attachmentCleanup';
import {
  loadAttachmentKeys,
  loadSecretFields,
  patchAttachments,
  referencedAttachmentIds,
  saveAttachmentKeys,
  saveSecretFields,
} from '../../storage/vaultStorage';
import type { AttachmentMeta, SecretSummary } from '../../types';
import {
  attachmentBytes,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_ENTRY,
  MAX_VAULT_ATTACHMENT_BYTES,
  formatFileSize,
} from '../attachmentLimits';
import { parseRecoveryCodes, RECOVERY_CODES_KEY, serializeRecoveryCodes } from '../recoveryCodes';
import { recoveryReveals } from '../recoveryReveals';
import { warn } from './helpers';
import { loadAttachmentFilesModule } from './lazyModules';
import type { VaultCore } from './types';

/** Encrypted files attached to entries, and the used marks on recovery codes. */
export function useAttachments({
  entriesRef,
  trashedEntriesRef,
  sessionLockedRef,
  setEntries,
  setTrashedEntries,
  setStatusMessage,
  markBackupDirty,
  ensureAccess,
  ensureIndexLoaded,
}: VaultCore) {
  /** One change at a time: each reads a list or a secret item and writes it back. */
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  const serial = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const run = queueRef.current.then(task, task);
    queueRef.current = run.catch(() => undefined);
    return run;
  }, []);
  const sweptRef = useRef(false);

  // Copies left behind when the app was killed (no encryption code at startup).
  useEffect(() => {
    void clearOpenedAttachments();
    void clearPickedCopies();
    void clearOldExports();
  }, []);

  /** Once per session, after files have been used: drops what a crash or failed delete left. */
  const sweepOrphans = useCallback(async () => {
    if (sweptRef.current) return;
    sweptRef.current = true;
    await loadAttachmentFilesModule().removeOrphanedFiles(await referencedAttachmentIds());
  }, []);

  const findEntry = useCallback(
    (id: string): SecretSummary | undefined =>
      entriesRef.current.find((item) => item.id === id && item.kind !== 'passkey'),
    [],
  );

  const showAttachments = useCallback(
    (entryId: string, attachments: AttachmentMeta[] | undefined) => {
      const show = (list: SecretSummary[]) =>
        list.some((item) => item.id === entryId)
          ? list.map((item) => (item.id === entryId ? { ...item, attachments } : item))
          : list;
      setEntries(show);
      // The entry may have been deleted while the file was being added; Undo brings both back.
      setTrashedEntries(show);
    },
    [setEntries, setTrashedEntries],
  );

  /** False (with a status message) when a file of `size` bytes doesn't fit. */
  const fitsLimits = useCallback((entry: SecretSummary, size: number) => {
    const used = attachmentBytes([...entriesRef.current, ...trashedEntriesRef.current]);
    const text =
      (entry.attachments?.length ?? 0) >= MAX_ATTACHMENTS_PER_ENTRY
        ? `An entry can hold ${MAX_ATTACHMENTS_PER_ENTRY} files. Remove one first.`
        : size > MAX_ATTACHMENT_BYTES
          ? `That file is too large. Each file can be up to ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`
          : used + size > MAX_VAULT_ATTACHMENT_BYTES
            ? `Not enough room. All files together can be up to ${formatFileSize(MAX_VAULT_ATTACHMENT_BYTES)}, including Recently deleted.`
            : null;
    if (text) setStatusMessage({ tone: 'error', text });
    return !text;
  }, []);

  const addAttachment = useCallback(
    async (entryId: string, file: { uri: string; name: string; mime?: string }) => {
      const files = loadAttachmentFilesModule();
      try {
        return await serial(async () => {
          const initial = findEntry(entryId);
          if (!ensureIndexLoaded() || !initial || sessionLockedRef.current) return false;
          // Size first: a huge file is never read.
          const size = await files.fileSize(file.uri);
          if (size === null) {
            setStatusMessage({ tone: 'error', text: 'Couldn’t read that file.' });
            return false;
          }
          if (!fitsLimits(initial, size)) return false;
          if (!(await ensureAccess('Authenticate to add a file'))) return false;
          const entry = findEntry(entryId);
          if (!entry || sessionLockedRef.current) return false;

          const plain = await files.readFileBase64(file.uri);
          const bytes = files.base64ByteLength(plain);
          if (!fitsLimits(entry, bytes)) return false;
          const id = files.newAttachmentId();
          const { key, sealed } = await files.sealAttachment(id, plain);
          const meta: AttachmentMeta = {
            id,
            name: files.safeFileName(file.name),
            mime: file.mime || 'application/octet-stream',
            size: bytes,
            addedAt: new Date().toISOString(),
          };
          // Ciphertext, key, then metadata: a crash never leaves the list pointing at nothing.
          await files.writeSealedFile(id, sealed);
          let attachments: AttachmentMeta[] | undefined;
          try {
            const keys = await loadAttachmentKeys(entryId, { strict: true });
            await saveAttachmentKeys(entryId, { ...keys, [id]: key });
            attachments = await patchAttachments(entryId, (current) => [...current, meta]);
          } catch (error) {
            await files.deleteAttachmentFiles([id]);
            throw error;
          }
          showAttachments(entryId, attachments);
          markBackupDirty();
          setStatusMessage({ tone: 'success', text: 'File added.' });
          await sweepOrphans();
          return true;
        });
      } catch (error) {
        warn('Failed to add an attachment', error);
        setStatusMessage({ tone: 'error', text: 'Couldn’t add that file. Please try again.' });
        return false;
      } finally {
        // The picker's cache copy is plaintext.
        await files.deletePickedCopy(file.uri);
      }
    },
    [ensureAccess, ensureIndexLoaded, markBackupDirty, serial, showAttachments, sweepOrphans],
  );

  const openAttachment = useCallback(
    async (entryId: string, attachmentId: string): Promise<string | null> => {
      const meta = findEntry(entryId)?.attachments?.find((item) => item.id === attachmentId);
      if (!meta || sessionLockedRef.current) return null;
      try {
        if (!(await ensureAccess('Authenticate to open this file'))) return null;
        if (sessionLockedRef.current) return null;
        const files = loadAttachmentFilesModule();
        const key = (await loadAttachmentKeys(entryId, { strict: true }))[attachmentId];
        if (!key) throw new Error('The attachment key is missing.');
        const uri = await files.writeOpenedFile(attachmentId, key, meta.name);
        // Locked while decrypting: no plaintext may outlive the lock.
        if (sessionLockedRef.current) {
          await files.clearOpenedAttachments();
          return null;
        }
        setStatusMessage(null);
        return uri;
      } catch (error) {
        warn('Failed to open an attachment', error);
        setStatusMessage({
          tone: 'error',
          text: 'This file couldn’t be opened. It may be damaged.',
        });
        return null;
      }
    },
    [ensureAccess],
  );

  const removeAttachment = useCallback(
    async (entryId: string, attachmentId: string) => {
      const listed = () =>
        !!findEntry(entryId)?.attachments?.some((item) => item.id === attachmentId);
      if (!ensureIndexLoaded() || !listed() || sessionLockedRef.current) return false;
      try {
        if (!(await ensureAccess('Authenticate to remove this file'))) return false;
        return await serial(async () => {
          if (!listed() || sessionLockedRef.current) return false;
          // The reverse of adding: metadata, key, then ciphertext.
          const attachments = await patchAttachments(entryId, (current) =>
            current.filter((item) => item.id !== attachmentId),
          );
          showAttachments(entryId, attachments);
          markBackupDirty();
          setStatusMessage({ tone: 'success', text: 'File removed.' });
          try {
            const { [attachmentId]: _removed, ...keys } = await loadAttachmentKeys(entryId, {
              strict: true,
            });
            await saveAttachmentKeys(entryId, keys);
            const stillUsed = [...entriesRef.current, ...trashedEntriesRef.current].some((entry) =>
              entry.attachments?.some((item) => item.id === attachmentId),
            );
            if (!stillUsed) {
              await loadAttachmentFilesModule().deleteAttachmentFiles([attachmentId]);
            }
          } catch (error) {
            // Already off the entry; the sweep collects the file.
            warn('Failed to delete a removed attachment', error);
          }
          await sweepOrphans();
          return true;
        });
      } catch (error) {
        warn('Failed to remove an attachment', error);
        setStatusMessage({ tone: 'error', text: 'Couldn’t remove that file. Please try again.' });
        return false;
      }
    },
    [ensureAccess, ensureIndexLoaded, markBackupDirty, serial, showAttachments, sweepOrphans],
  );

  const setRecoveryCodeUsed = useCallback(
    async (entryId: string, index: number, used: boolean) => {
      if (!ensureIndexLoaded() || !findEntry(entryId) || sessionLockedRef.current) return false;
      try {
        // Already authenticated to show these codes: no second prompt for each tick.
        const onScreen = recoveryReveals.has(entryId);
        if (!onScreen && !(await ensureAccess('Authenticate to change recovery codes'))) {
          return false;
        }
        return await serial(async () => {
          if (!findEntry(entryId) || sessionLockedRef.current) return false;
          const fields = await loadSecretFields(entryId, { strict: true });
          const codes = parseRecoveryCodes(
            fields.find((field) => field.key === RECOVERY_CODES_KEY)?.value,
          );
          if (!codes[index]) return false;
          codes[index] = { ...codes[index], used };
          await saveSecretFields(
            entryId,
            fields.map((field) =>
              field.key === RECOVERY_CODES_KEY
                ? { ...field, value: serializeRecoveryCodes(codes) }
                : field,
            ),
          );
          markBackupDirty();
          return true;
        });
      } catch (error) {
        warn('Failed to mark a recovery code', error);
        setStatusMessage({ tone: 'error', text: 'Couldn’t save that change. Please try again.' });
        return false;
      }
    },
    [ensureAccess, ensureIndexLoaded, markBackupDirty, serial],
  );

  return { addAttachment, openAttachment, removeAttachment, setRecoveryCodeUsed };
}
