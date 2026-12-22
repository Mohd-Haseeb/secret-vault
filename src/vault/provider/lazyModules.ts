import type * as BackupModule from '../../backup';
import type * as ImportModule from '../../import';
import type * as AttachmentFilesModule from '../../storage/attachmentFiles';
import type * as WifiShareModule from '../../utils/wifiShare';
import type * as WifiShareCleanupModule from '../../utils/wifiShareCleanup';

let importModule: typeof ImportModule | null = null;
/** The importers (CSV parser, format mappers) load on the first import. */
export function loadImportModule(): typeof ImportModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  importModule ??= require('../../import') as typeof ImportModule;
  return importModule;
}

let backupModule: typeof BackupModule | null = null;
/** The backup code (PBKDF2, file I/O) loads on first export/import, not at startup. */
export function loadBackupModule(): typeof BackupModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  backupModule ??= require('../../backup') as typeof BackupModule;
  return backupModule;
}

/** Deletes a backup/import file only if the backup module was ever loaded (nothing to delete otherwise). */
export async function deleteBackupFileIfLoaded(uri: string): Promise<void> {
  if (backupModule) {
    await backupModule.deleteBackupFile(uri);
  }
}

let wifiShareModule: typeof WifiShareModule | null = null;

/** Loaded on first use: the PNG encoder and file APIs aren't needed at startup. */
export function loadWifiShareModule(): typeof WifiShareModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  wifiShareModule ??= require('../../utils/wifiShare') as typeof WifiShareModule;
  return wifiShareModule;
}

/** Only the cleanup (no QR encoder): runs at launch. */
export function loadWifiShareCleanupModule(): typeof WifiShareCleanupModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('../../utils/wifiShareCleanup') as typeof WifiShareCleanupModule;
}

/** Removes shared Wi-Fi QR images if a share ever happened in this session. */
export function clearWifiQrImagesIfLoaded(): void {
  if (wifiShareModule) void wifiShareModule.clearWifiQrImages();
}

let attachmentFilesModule: typeof AttachmentFilesModule | null = null;
/** Attachment encryption and files: loaded on the first attachment, not at startup. */
export function loadAttachmentFilesModule(): typeof AttachmentFilesModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  attachmentFilesModule ??= require('../../storage/attachmentFiles') as typeof AttachmentFilesModule;
  return attachmentFilesModule;
}

/** Deletes decrypted copies made for viewing, if any attachment was opened in this session. */
export function clearOpenedAttachmentsIfLoaded(): void {
  if (attachmentFilesModule) void attachmentFilesModule.clearOpenedAttachments();
}
