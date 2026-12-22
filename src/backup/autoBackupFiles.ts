import { requireOptionalNativeModule } from 'expo';
import * as FileSystem from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import {
  deleteIosBackupFile,
  getIosBackupFolderLabel,
  listIosBackupFolder,
  pickIosBackupFolder,
  writeIosBackupFile,
} from '../../modules/vault-autofill';
import type { AutoBackupFileRef } from '../storage/autoBackupStorage';

/** Newest auto backups kept in the folder; older ones matching the auto name are deleted. */
export const AUTO_BACKUP_KEEP = 5;
/** One more is kept: the oldest up to this much older than the newest. */
const AUTO_BACKUP_OLDER_MS = 30 * 24 * 60 * 60 * 1000;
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

/** When a backup was made, from its name (local time). */
function autoBackupTime(name: string): number {
  const [y, m, d, time] = autoBackupSortKey(name)[0].split('-');
  return new Date(+y, +m - 1, +d, +time.slice(0, 2), +time.slice(2)).getTime();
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
export const IOS_BOOKMARK_PREFIX = 'ios-bookmark://';
const IOS_BOOKMARK_FALLBACK_LABEL = 'Files › Chosen folder';

const iosBookmarkLabels = new Map<string, string>();
let lastIosBookmarkLabel: string | null = null;

function isIosBookmark(uri: string): boolean {
  return uri.startsWith(IOS_BOOKMARK_PREFIX);
}

function hasNativeIosBookmarkPicker(): boolean {
  try {
    const mod = requireOptionalNativeModule<{ pickBackupFolder?: unknown }>('VaultAutofill');
    return typeof mod?.pickBackupFolder === 'function';
  } catch {
    return false;
  }
}

/** "Documents › Backups" from a SAF tree URI; opaque providers (Drive) get a generic name. */
export function folderLabelFromUri(uri: string): string {
  if (isIosBookmark(uri)) {
    return iosBookmarkLabels.get(uri) ?? lastIosBookmarkLabel ?? IOS_BOOKMARK_FALLBACK_LABEL;
  }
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

/**
 * The app's own `Documents/Backups/` folder, resolved now. Its absolute path includes the
 * app container, which iOS may move on an update, so a stored copy of it is never trusted:
 * a stored non-bookmark folder on iOS only means "the app's Backups folder".
 */
export function iosBackupFolder(): string | null {
  const dir = FileSystem.documentDirectory;
  return dir ? `${dir}Backups/` : null;
}

/** An iOS file in the app's Backups folder, re-resolved by name (the container may have moved). */
function currentIosBackupUri(uri: string): string | null {
  const base = iosBackupFolder();
  const name = fileNameFromUri(uri);
  return base && isAutoBackupFileName(name) ? `${base}${name}` : null;
}

/** Android: opens the system folder picker. iOS: opens security-scoped folder picker when native, else Documents/Backups/. */
export async function pickBackupFolder(): Promise<string | null> {
  if (Platform.OS === 'android') {
    const res = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
    return res.granted ? res.directoryUri : null;
  }
  const picked = await pickIosBackupFolder?.();
  if (picked?.uri) {
    const label = picked.label || (await getIosBackupFolderLabel?.()) || '';
    if (label) {
      iosBookmarkLabels.set(picked.uri, label);
      lastIosBookmarkLabel = label;
    }
    return picked.uri;
  }
  if (hasNativeIosBookmarkPicker()) {
    return null;
  }
  const folder = iosBackupFolder();
  if (!folder) return null;
  await FileSystem.makeDirectoryAsync(folder, { intermediates: true });
  return folder;
}

/** Refreshes the label for an iOS security-scoped bookmark when available. */
export async function refreshIosBackupFolderLabel(uri: string): Promise<string | null> {
  if (!isIosBookmark(uri)) return null;
  const label = await getIosBackupFolderLabel?.();
  if (label) {
    iosBookmarkLabels.set(uri, label);
    lastIosBookmarkLabel = label;
  }
  return label ?? null;
}

/** File URIs in the folder. Throws when the folder is gone or its permission was revoked. */
export async function listBackupFolder(folder: string): Promise<string[]> {
  if (Platform.OS === 'android') {
    return FileSystem.StorageAccessFramework.readDirectoryAsync(folder);
  }
  if (isIosBookmark(folder)) {
    const listed = await listIosBackupFolder?.();
    if (!listed) throw new Error('Backup folder not accessible');
    return listed;
  }
  // The stored path may name an old app container: list the current one.
  const current = iosBackupFolder();
  if (!current) throw new Error('Backup folder not accessible');
  await FileSystem.makeDirectoryAsync(current, { intermediates: true }).catch(() => undefined);
  const names = await FileSystem.readDirectoryAsync(current);
  return names.map((name) => `${current}${name}`);
}

/** Creates the file and writes `text`. Removes a half-written file on failure. */
export async function writeAutoBackupFile(
  folder: string,
  name: string,
  text: string,
): Promise<string> {
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
    throw new Error('Invalid automatic backup file name');
  }
  if (Platform.OS === 'android') {
    const uri = await FileSystem.StorageAccessFramework.createFileAsync(
      folder,
      name,
      'application/octet-stream',
    );
    try {
      await FileSystem.writeAsStringAsync(uri, text);
    } catch (error) {
      await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
      throw error;
    }
    return uri;
  }
  if (isIosBookmark(folder)) {
    const uri = await writeIosBackupFile?.(name, text);
    if (!uri) throw new Error('Could not write automatic backup');
    return uri;
  }
  // Always the current Documents/Backups/, whatever path was stored (see iosBackupFolder).
  const allowedBase = iosBackupFolder();
  if (!allowedBase) {
    throw new Error('Documents/Backups/ is not available');
  }
  const uri = `${allowedBase}${name}`;
  if (!uri.startsWith(allowedBase) || uri.slice(allowedBase.length).includes('/') || uri.slice(allowedBase.length).includes('..')) {
    throw new Error('Invalid automatic backup file path');
  }
  await FileSystem.makeDirectoryAsync(allowedBase, { intermediates: true });
  try {
    await FileSystem.writeAsStringAsync(uri, text);
  } catch (error) {
    await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
    throw error;
  }
  return uri;
}

/**
 * Deletes all but the newest `keep` auto backups and one older one. Five quick changes after
 * something went missing (a partial restore, a repair) would otherwise push out every backup that
 * still had it. Only files named like an auto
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
    if (!isAutoBackupFileName(file.name)) continue;
    if (Platform.OS === 'ios' && file.uri.startsWith('file://')) {
      // Tracked before an update may have moved the container: use today's path.
      const uri = currentIosBackupUri(file.uri);
      if (uri) byUri.set(uri, { uri, name: fileNameFromUri(uri) });
      continue;
    }
    byUri.set(file.uri, file);
  }
  const sorted = [...byUri.values()].sort(compareAutoBackupNewestFirst);
  const kept = sorted.slice(0, keep);
  const rest = sorted.slice(keep);
  if (rest.length > 0) {
    const oldestAllowed = autoBackupTime(sorted[0].name) - AUTO_BACKUP_OLDER_MS;
    const older = rest.filter((file) => autoBackupTime(file.name) >= oldestAllowed).pop() ?? rest[0];
    kept.push(older);
    rest.splice(rest.indexOf(older), 1);
  }
  for (const old of rest) {
    try {
      if (isIosBookmark(old.uri)) {
        const deleted = await deleteIosBackupFile?.(old.uri);
        if (!deleted) throw new Error('Failed to delete old automatic backup');
      } else {
        await FileSystem.deleteAsync(old.uri, { idempotent: true });
      }
    } catch (error) {
      console.warn('Failed to delete an old automatic backup', error);
      kept.push(old); // retry next time
    }
  }
  return kept;
}
