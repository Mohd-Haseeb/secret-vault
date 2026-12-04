import * as FileSystem from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import type { AutoBackupFileRef } from '../storage/autoBackupStorage';

/** Newest auto backups kept in the folder; older ones matching the auto name are deleted. */
export const AUTO_BACKUP_KEEP = 5;
const AUTO_PREFIX = 'SecretVault-auto-';
/** `SecretVault-auto-YYYY-MM-DD-HHmm.svbackup`, optionally with the " (1)" a provider adds on a name clash. */
const AUTO_NAME = /^SecretVault-auto-\d{4}-\d{2}-\d{2}-\d{4}( \(\d+\))?\.svbackup$/;

const pad = (n: number) => String(n).padStart(2, '0');

/** Local time, so the name matches the clock the user sees. Same extension as manual export. */
export function autoBackupFileName(now: Date = new Date()): string {
  return (
    `${AUTO_PREFIX}${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}.svbackup`
  );
}

export function isAutoBackupFileName(name: string): boolean {
  return AUTO_NAME.test(name);
}

/** Timestamp part and the provider's clash counter (" (1)" = 1, none = 0). */
function autoBackupSortKey(name: string): [string, number] {
  const match = /^SecretVault-auto-(\d{4}-\d{2}-\d{2}-\d{4})(?: \((\d+)\))?\.svbackup$/.exec(name);
  return match ? [match[1], match[2] ? Number(match[2]) : 0] : [name, 0];
}

/**
 * Newest first. Plain name order would put "… (1).svbackup" (written later, in
 * the same minute) before the base name as *older*, since ' ' < '.'.
 */
export function compareAutoBackupNewestFirst(
  a: { name: string },
  b: { name: string },
): number {
  const [aTime, aCopy] = autoBackupSortKey(a.name);
  const [bTime, bCopy] = autoBackupSortKey(b.name);
  if (aTime !== bTime) return aTime < bTime ? 1 : -1;
  return bCopy - aCopy;
}

/** The file name a (possibly percent-encoded SAF document) URI ends with; '' when unknowable. */
export function fileNameFromUri(uri: string): string {
  let decoded = uri;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
    // keep the raw URI
  }
  const tail = decoded.slice(decoded.lastIndexOf('/') + 1);
  return tail.slice(tail.lastIndexOf(':') + 1);
}

export const IOS_BACKUP_LABEL = 'Files › On My iPhone › Secret Vault › Backups';

/** "Documents › Backups" from a SAF tree URI; opaque providers (Drive) get a generic name. */
export function folderLabelFromUri(uri: string): string {
  if (!uri.startsWith('content://')) return IOS_BACKUP_LABEL;
  const authority = /^content:\/\/([^/]+)/.exec(uri)?.[1] ?? '';
  let tree = /\/tree\/([^/]+)/.exec(uri)?.[1] ?? '';
  try {
    tree = decodeURIComponent(tree);
  } catch {
    // keep raw
  }
  if (authority.includes('externalstorage')) {
    const [volume, ...rest] = tree.split(':');
    const path = rest.join(':').split('/').filter(Boolean);
    const root = volume === 'primary' ? 'Internal storage' : 'SD card';
    return path.length > 0 ? path.join(' › ') : root;
  }
  if (authority.includes('docs.storage') || authority.includes('google.android.apps.docs')) {
    return 'Google Drive folder';
  }
  if (authority.includes('downloads')) return 'Downloads';
  return 'Chosen folder';
}

export function iosBackupFolder(): string | null {
  const dir = FileSystem.documentDirectory;
  return dir ? `${dir}Backups/` : null;
}

/** Android: opens the system folder picker (permission is persisted by expo-file-system). */
export async function pickBackupFolder(): Promise<string | null> {
  if (Platform.OS === 'android') {
    const res = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
    return res.granted ? res.directoryUri : null;
  }
  const folder = iosBackupFolder();
  if (!folder) return null;
  await FileSystem.makeDirectoryAsync(folder, { intermediates: true });
  return folder;
}

/** File URIs in the folder. Throws when the folder is gone or its permission was revoked. */
export async function listBackupFolder(folder: string): Promise<string[]> {
  if (Platform.OS === 'android') {
    return FileSystem.StorageAccessFramework.readDirectoryAsync(folder);
  }
  await FileSystem.makeDirectoryAsync(folder, { intermediates: true }).catch(() => undefined);
  const names = await FileSystem.readDirectoryAsync(folder);
  return names.map((name) => `${folder}${name}`);
}

/** Creates the file and writes `text`. Removes a half-written file on failure. */
export async function writeAutoBackupFile(
  folder: string,
  name: string,
  text: string,
): Promise<string> {
  const uri =
    Platform.OS === 'android'
      ? await FileSystem.StorageAccessFramework.createFileAsync(
          folder,
          name,
          'application/octet-stream',
        )
      : `${folder}${name}`;
  try {
    await FileSystem.writeAsStringAsync(uri, text);
  } catch (error) {
    await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
    throw error;
  }
  return uri;
}

/**
 * Deletes all but the newest `keep` auto backups. Only files named like an auto
 * backup (from the folder listing) or written by this app (tracked) are ever
 * candidates; nothing else in the folder is touched. Returns the files kept.
 */
export async function rotateAutoBackups(
  listing: string[],
  tracked: AutoBackupFileRef[],
  keep: number = AUTO_BACKUP_KEEP,
): Promise<AutoBackupFileRef[]> {
  const byUri = new Map<string, AutoBackupFileRef>();
  for (const uri of listing) {
    const name = fileNameFromUri(uri);
    if (isAutoBackupFileName(name)) byUri.set(uri, { uri, name });
  }
  for (const file of tracked) {
    if (isAutoBackupFileName(file.name)) byUri.set(file.uri, file);
  }
  const sorted = [...byUri.values()].sort(compareAutoBackupNewestFirst);
  const kept = sorted.slice(0, keep);
  for (const old of sorted.slice(keep)) {
    try {
      await FileSystem.deleteAsync(old.uri, { idempotent: true });
    } catch (error) {
      console.warn('Failed to delete an old automatic backup', error);
      kept.push(old); // retry next time
    }
  }
  return kept;
}
