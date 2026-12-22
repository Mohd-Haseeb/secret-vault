/**
 * The backup folder: a directory the user picked (File System Access API), usually the
 * folder the phone's automatic backups land in, synced to this computer (and the phone) by a
 * tool the user chose, e.g. Syncthing over Wi-Fi. The extension reads backups from it and
 * writes one file into it: its encrypted changes file (`SecretVault-changes-<id>.svchanges`)
 * for the app to apply. Nothing else in the folder is ever written or deleted.
 * The handle is kept in IndexedDB (handles can't go in chrome.storage); Chrome asks again
 * for access in each browser session. Firefox has no folder picker: `foldersSupported` is
 * false there, files are picked by hand and the changes file is saved as a download.
 *
 * Pages only: the worker never touches the folder.
 */
import { send, type CandidateFile, type VaultMeta } from './messages';

const DB = 'secret-vault';
const STORE = 'handles';
const KEY = 'backup-folder';
/** The phone's own limit. A backup with 20 MB of attached files is about 27 MB. */
const MAX_FILE_BYTES = 64 * 1024 * 1024;

/** Automatic backups ("SecretVault-auto-2026-12-07-0930.svbackup") and manual exports. */
const BACKUP_NAME = /^(SecretVault-auto-\d{4}-\d{2}-\d{2}-\d{4}|secret-vault-\d{4}-\d{2}-\d{2}[^/]*)\.svbackup$/;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export function foldersSupported(): boolean {
  return typeof window.showDirectoryPicker === 'function';
}

export async function loadFolder(): Promise<FileSystemDirectoryHandle | null> {
  if (!foldersSupported()) return null;
  const handle = await tx<unknown>('readonly', (s) => s.get(KEY));
  return handle instanceof FileSystemDirectoryHandle ? handle : null;
}

export async function saveFolder(handle: FileSystemDirectoryHandle): Promise<void> {
  await tx('readwrite', (s) => s.put(handle, KEY));
}

export async function clearFolder(): Promise<void> {
  await tx('readwrite', (s) => s.delete(KEY));
}

export function isBackupFileName(name: string): boolean {
  return BACKUP_NAME.test(name);
}

/** The newest backup file in the folder (by modification time, then name), or null. */
export async function newestBackup(dir: FileSystemDirectoryHandle): Promise<File | null> {
  let best: File | null = null;
  for await (const entry of dir.values()) {
    if (entry.kind !== 'file' || !isBackupFileName(entry.name)) continue;
    const file = await entry.getFile();
    if (file.size > MAX_FILE_BYTES) continue;
    if (
      !best ||
      file.lastModified > best.lastModified ||
      (file.lastModified === best.lastModified && file.name > best.name)
    ) {
      best = file;
    }
  }
  return best;
}

export type FolderCheck =
  | { state: 'none' }
  | { state: 'needs-permission'; name: string }
  | { state: 'empty'; name: string }
  | { state: 'same'; name: string }
  | { state: 'newer'; name: string; candidate: CandidateFile };

/**
 * Looks for a backup in the folder that differs from the one already loaded. Never prompts:
 * call `requestFolderAccess` from a click first when the state is 'needs-permission'.
 */
export async function checkFolder(meta: VaultMeta | null): Promise<FolderCheck> {
  const dir = await loadFolder();
  if (!dir) return { state: 'none' };
  if ((await dir.queryPermission({ mode: 'read' })) !== 'granted') {
    return { state: 'needs-permission', name: dir.name };
  }
  const file = await newestBackup(dir);
  if (!file) return { state: 'empty', name: dir.name };
  if (meta && meta.source.kind === 'folder' && meta.source.name === file.name && meta.source.modified === file.lastModified) {
    return { state: 'same', name: dir.name };
  }
  return {
    state: 'newer',
    name: dir.name,
    candidate: {
      text: await file.text(),
      source: { kind: 'folder', name: file.name, modified: file.lastModified },
    },
  };
}

/** Must run from a user click. */
export async function requestFolderAccess(mode: FileSystemPermissionMode = 'read'): Promise<boolean> {
  const dir = await loadFolder();
  if (!dir) return false;
  return (await dir.requestPermission({ mode })) === 'granted';
}

const CHANGES_NAME = /^SecretVault-changes-[A-Za-z0-9]{1,32}\.svchanges$/;

export type ChangesSync = 'written' | 'removed' | 'unchanged' | 'no-folder' | 'needs-permission';

/**
 * Writes this browser's changes file into the backup folder (or removes it when nothing is
 * pending). `onlyIfMissing`: rewrite only when the file is gone (the app deletes it after
 * applying, and the changes stay until a backup confirms them). Never prompts.
 */
export async function syncChangesFile(options: { onlyIfMissing?: boolean } = {}): Promise<ChangesSync> {
  const dir = await loadFolder().catch(() => null);
  if (!dir) return 'no-folder';
  if ((await dir.queryPermission({ mode: 'readwrite' })) !== 'granted') return 'needs-permission';
  const { name, text } = await send({ type: 'changes-file' });
  if (!CHANGES_NAME.test(name)) throw new Error('Unexpected changes file name.');
  const exists = await dir
    .getFileHandle(name)
    .then(() => true)
    .catch(() => false);
  if (text === null) {
    if (!exists) return 'unchanged';
    await dir.removeEntry(name);
    return 'removed';
  }
  if (options.onlyIfMissing && exists) return 'unchanged';
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(text);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
  return 'written';
}

/** Saves the changes file where the user chooses (no folder set up). */
export async function downloadChangesFile(): Promise<number> {
  const { name, text, count } = await send({ type: 'changes-file' });
  if (text === null) return 0;
  const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  return count;
}
