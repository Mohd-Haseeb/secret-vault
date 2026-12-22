/** Encrypted attachment files and their temporary decrypted copies. */
import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import { openSealedAttachment } from '../backup/attachmentCrypto';
import {
  attachmentStoreDir,
  deleteAttachmentFiles,
  openedAttachmentsDir,
} from './attachmentCleanup';

export { base64ByteLength, sealAttachment } from '../backup/attachmentCrypto';
export {
  clearOpenedAttachments,
  deleteAttachmentFiles,
  discardOpenedAttachment,
} from './attachmentCleanup';

/** A file nothing refers to is only removed once it is this old (an add may still be running). */
export const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_NAME_LENGTH = 80;

export function newAttachmentId(): string {
  return `att_${Crypto.randomUUID()}`;
}

/**
 * A file name that is safe to create and to show: no path separators, control characters or
 * leading dots, at most 80 characters with the extension kept.
 */
export function safeFileName(name: string): string {
  // Half an emoji (cut by an earlier limit) can't be written to a path.
  const cleaned = Array.from(name)
    .filter((char) => char.length > 1 || char < '\ud800' || char > '\udfff')
    .join('')
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[/\\:*?"<>|]/g, '_')
    .replace(/^[.\s]+/, '')
    .trim();
  if (!cleaned) return 'file';
  if (cleaned.length <= MAX_NAME_LENGTH) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  const extension = dot > 0 && cleaned.length - dot <= 12 ? cleaned.slice(dot) : '';
  let stem = '';
  for (const char of cleaned) {
    if (stem.length + char.length > MAX_NAME_LENGTH - extension.length) break;
    stem += char;
  }
  return `${stem}${extension}`;
}

/** Size of a picked file, known before any of it is read; null when it can't be told. */
export async function fileSize(uri: string): Promise<number | null> {
  const info = await FileSystem.getInfoAsync(uri);
  return info.exists && typeof info.size === 'number' ? info.size : null;
}

export async function readFileBase64(uri: string): Promise<string> {
  return FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
}

/** Deletes the picker's plaintext copy. Only inside the cache: never the user's own file. */
export async function deletePickedCopy(uri: string): Promise<void> {
  const cache = FileSystem.cacheDirectory;
  if (!cache || !uri.startsWith(cache)) return;
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch (error) {
    console.warn('Failed to delete a picked file copy', error);
  }
}

function storePath(id: string): string {
  const dir = attachmentStoreDir();
  if (!dir) throw new Error('No documents directory available');
  return `${dir}${id}`;
}

export async function writeSealedFile(id: string, sealedBase64: string): Promise<void> {
  const dir = attachmentStoreDir();
  if (!dir) throw new Error('No documents directory available');
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  await FileSystem.writeAsStringAsync(storePath(id), sealedBase64, {
    encoding: FileSystem.EncodingType.Base64,
  });
}

export async function readSealedFile(id: string): Promise<string> {
  return readFileBase64(storePath(id));
}

/** Decrypts into a new random cache folder, under the file's own name; returns its URI. */
export async function writeOpenedFile(
  id: string,
  key: string,
  name: string,
): Promise<string> {
  const root = openedAttachmentsDir();
  if (!root) throw new Error('No cache directory available');
  const plain = await openSealedAttachment(id, key, await readSealedFile(id));
  const dir = `${root}${Crypto.randomUUID()}/`;
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  const uri = `${dir}${encodeURIComponent(safeFileName(name))}`;
  await FileSystem.writeAsStringAsync(uri, plain, { encoding: FileSystem.EncodingType.Base64 });
  return uri;
}

/**
 * Removes files nothing refers to any more (a crash between writes, a failed delete) once they
 * are a day old. `referenced` null means the vault can't say for sure: nothing is deleted.
 */
export async function removeOrphanedFiles(
  referenced: ReadonlySet<string> | null,
  nowMs: number = Date.now(),
): Promise<void> {
  const dir = attachmentStoreDir();
  if (!dir || !referenced) return;
  try {
    const info = await FileSystem.getInfoAsync(dir);
    if (!info.exists) return;
    const orphans: string[] = [];
    for (const name of await FileSystem.readDirectoryAsync(dir)) {
      if (referenced.has(name)) continue;
      const file = await FileSystem.getInfoAsync(`${dir}${name}`);
      // modificationTime is in seconds; unknown age means keep.
      if (!file.exists || !file.modificationTime) continue;
      if (nowMs - file.modificationTime * 1000 >= ORPHAN_MIN_AGE_MS) orphans.push(name);
    }
    await deleteAttachmentFiles(orphans);
  } catch (error) {
    console.warn('Failed to remove orphaned attachment files', error);
  }
}
