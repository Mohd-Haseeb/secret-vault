/**
 * Where attachment files live and how to remove them. Kept apart from attachmentFiles.ts so the
 * cleanup at launch and deleting an entry don't load the encryption code.
 */
import * as FileSystem from 'expo-file-system/legacy';

/** Hidden: on iOS the Documents folder shows in the Files app. The contents are encrypted. */
const STORE_DIR = '.attachments/';
/** Decrypted copies for viewing and "Open with". */
const OPENED_DIR = 'opened-attachments/';
/** Where expo-document-picker (both platforms) and expo-image-picker (iOS) put their copies. */
const PICKED_DIRS = ['DocumentPicker/', 'ImagePicker/'];
/** Encrypted backups made for saving or sharing, each in a folder named after when it was made. */
const EXPORTS_DIR = 'exports/';
/** How long an app that was given a backup may take to read it. */
export const EXPORT_KEEP_MS = 10 * 60 * 1000;

export function attachmentStoreDir(): string | null {
  const documents = FileSystem.documentDirectory;
  return documents ? `${documents}${STORE_DIR}` : null;
}

export function openedAttachmentsDir(): string | null {
  const cache = FileSystem.cacheDirectory;
  return cache ? `${cache}${OPENED_DIR}` : null;
}

export function exportsDir(): string | null {
  const cache = FileSystem.cacheDirectory;
  return cache ? `${cache}${EXPORTS_DIR}` : null;
}

/** Removes exported backups older than EXPORT_KEEP_MS; a newer one may still be being read. */
export async function clearOldExports(now: number = Date.now()): Promise<void> {
  const dir = exportsDir();
  if (!dir) return;
  try {
    if (!(await FileSystem.getInfoAsync(dir)).exists) return;
    for (const name of await FileSystem.readDirectoryAsync(dir)) {
      const age = now - Number(name);
      // A date in the future means the clock was changed: the age is unknown, so don't keep it.
      if (age >= 0 && age < EXPORT_KEEP_MS) continue;
      await FileSystem.deleteAsync(`${dir}${name}`, { idempotent: true });
    }
  } catch (error) {
    console.warn('Failed to clear old exported backups', error);
  }
}

/** Every attached file, sealed or opened. Throws when the folder can't be removed. */
export async function eraseAttachmentStore(): Promise<void> {
  const dir = attachmentStoreDir();
  if (dir) await FileSystem.deleteAsync(dir, { idempotent: true });
  await clearOpenedAttachments();
  await clearPickedCopies();
  const exported = exportsDir();
  if (exported) await FileSystem.deleteAsync(exported, { idempotent: true });
}

/**
 * Copies the file picker left behind when the app was killed before they were used (a CSV to
 * import, a photo to attach). Only at launch: later one may be in use.
 */
export async function clearPickedCopies(): Promise<void> {
  const cache = FileSystem.cacheDirectory;
  if (!cache) return;
  for (const dir of PICKED_DIRS) {
    try {
      await FileSystem.deleteAsync(`${cache}${dir}`, { idempotent: true });
    } catch (error) {
      console.warn('Failed to clear picked files', error);
    }
  }
}

export async function clearOpenedAttachments(): Promise<void> {
  const dir = openedAttachmentsDir();
  if (!dir) return;
  try {
    await FileSystem.deleteAsync(dir, { idempotent: true });
  } catch (error) {
    console.warn('Failed to clear opened attachments', error);
  }
}

/** Removes one decrypted copy (with its random folder); other URIs are left alone. */
export async function discardOpenedAttachment(uri: string): Promise<void> {
  const dir = openedAttachmentsDir();
  if (!dir || !uri.startsWith(dir)) return;
  const folder = uri.slice(0, uri.lastIndexOf('/') + 1);
  if (folder.length <= dir.length) return;
  try {
    await FileSystem.deleteAsync(folder, { idempotent: true });
  } catch (error) {
    console.warn('Failed to delete an opened attachment', error);
  }
}

/** Best effort: a file that stays behind is unreadable without its key and is swept later. */
export async function deleteAttachmentFiles(ids: readonly string[]): Promise<void> {
  const dir = attachmentStoreDir();
  if (!dir) return;
  for (const id of ids) {
    // Ids are validated before they get here; never let one leave the folder.
    if (!id || id.startsWith('.') || id.includes('/')) continue;
    try {
      await FileSystem.deleteAsync(`${dir}${id}`, { idempotent: true });
    } catch (error) {
      console.warn('Failed to delete an attachment file', error);
    }
  }
}
