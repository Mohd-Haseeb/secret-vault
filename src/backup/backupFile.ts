import * as FileSystem from 'expo-file-system/legacy';

/** Writes the backup text to the cache directory and returns its file:// URI. */
export async function writeBackupFile(name: string, text: string): Promise<string> {
  const dir = FileSystem.cacheDirectory;
  if (!dir) throw new Error('No cache directory available');
  const uri = `${dir}${name}`;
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

export async function deleteBackupFile(uri: string): Promise<void> {
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch (error) {
    console.warn('Failed to delete exported backup', error);
  }
}
