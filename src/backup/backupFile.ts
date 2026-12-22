import * as FileSystem from 'expo-file-system/legacy';
import { clearOldExports, exportsDir } from '../storage/attachmentCleanup';

/**
 * Writes the backup text to the cache directory and returns its file:// URI. Each file gets its
 * own folder: two made on one day have the same name, and an app may still be reading the first.
 */
export async function writeBackupFile(name: string, text: string): Promise<string> {
  const dir = exportsDir();
  if (!dir) throw new Error('No cache directory available');
  await clearOldExports();
  const folder = `${dir}${Date.now()}/`;
  await FileSystem.makeDirectoryAsync(folder, { intermediates: true });
  const uri = `${folder}${name}`;
  await FileSystem.writeAsStringAsync(uri, text);
  return uri;
}

/** Larger files are refused: reading one as a string would exhaust memory. */
export const MAX_READ_BYTES = 64 * 1024 * 1024;

/** Reads file:// and content:// URIs (legacy API supports both). */
export async function readBackupFile(uri: string): Promise<string> {
  try {
    const info = await FileSystem.getInfoAsync(uri);
    if (info.exists && typeof info.size === 'number' && info.size > MAX_READ_BYTES) {
      throw new Error('That file is too large to be a backup or password export.');
    }
  } catch (error) {
    // Size unknown (some content:// providers): read anyway.
    if (error instanceof Error && error.message.startsWith('That file is too large')) throw error;
  }
  return FileSystem.readAsStringAsync(uri);
}

/** Deletes an exported backup with its folder, or the picker's copy of a file. */
export async function deleteBackupFile(uri: string): Promise<void> {
  try {
    const dir = exportsDir();
    const folder = uri.slice(0, uri.lastIndexOf('/') + 1);
    const ownFolder = !!dir && folder.startsWith(dir) && folder.length > dir.length;
    await FileSystem.deleteAsync(ownFolder ? folder : uri, { idempotent: true });
  } catch (error) {
    console.warn('Failed to delete exported backup', error);
  }
}
