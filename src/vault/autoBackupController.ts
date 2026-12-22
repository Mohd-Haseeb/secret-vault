import type * as BackupModule from '../backup';
import {
  AutoBackupKeyRecord,
  deleteAutoBackupKeyRecord,
  emptyStoredAutoBackupState,
  loadAutoBackupKeyRecord,
  loadAutoBackupState,
  saveAutoBackupKeyRecord,
  saveAutoBackupState,
  StoredAutoBackupState,
} from '../storage/autoBackupStorage';
import { AutoBackupStatus } from '../types';
import type { BackupReadResult } from './backupRead';

let backupModule: typeof BackupModule | null = null;
/** PBKDF2 and the file code load on first use, not at startup. */
function loadBackup(): typeof BackupModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  backupModule ??= require('../backup') as typeof BackupModule;
  return backupModule;
}

/** A backup runs this long after the last change while the app is in the foreground. */
export const AUTO_BACKUP_DEBOUNCE_MS = 45_000;
/** On app open, a pending change is backed up at once when the last backup is older than this. */
export const AUTO_BACKUP_STALE_MS = 24 * 60 * 60 * 1000;

export type AutoBackupDeps = {
  isEnabled: () => boolean;
  /** Backups never run while the vault is locked. */
  isLocked: () => boolean;
  /** Strict read of every entry (no auth prompt). */
  readEntries: () => Promise<BackupReadResult>;
  appVersion: string;
  /** Chrome-extension change ids handled here, written into each backup (optional). */
  readHandledChanges?: () => Promise<string[]>;
  onChange: (status: AutoBackupStatus) => void;
  now?: () => number;
};

class FolderError extends Error {}

/** Outcome of one backup attempt. `skipped`: nothing to back up (empty vault), no file written. */
export type AutoBackupRunResult = 'saved' | 'skipped' | 'failed';

function sameStatus(a: AutoBackupStatus, b: AutoBackupStatus): boolean {
  for (const key of Object.keys(a) as (keyof AutoBackupStatus)[]) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export const emptyAutoBackupStatus: AutoBackupStatus = {
  enabled: false,
  configured: false,
  hasFolder: false,
  hasPassword: false,
  folderLabel: null,
  lastSuccessAt: null,
  lastAttemptAt: null,
  lastError: null,
  dirty: false,
  running: false,
  ready: false,
};

function b64ToBytes(value: string): Uint8Array {
  return loadBackup().base64ToBytes(value);
}

/**
 * Automatic encrypted backups. Plain TypeScript (no React) so the scheduling is
 * testable; VaultProvider owns one instance through useAutoBackup.
 *
 * Scheduling: any data change calls markDirty(), which (re)starts a 45 s timer;
 * the timer backs up if the app is still open and unlocked. Going to the
 * background backs up at once when dirty. Opening/unlocking the app backs up at
 * once when dirty and the last backup is older than 24 h, otherwise starts the
 * normal timer. Nothing ever runs while the vault is locked or while another
 * backup is running. A failed backup stays dirty and is retried by the next
 * change, background or app open (no retry loop).
 */
export class AutoBackupController {
  private stored: StoredAutoBackupState = { ...emptyStoredAutoBackupState };
  private hasKey = false;
  private running = false;
  private inFlight: Promise<AutoBackupRunResult> | null = null;
  private lastEmitted: AutoBackupStatus | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Incremented per change; a backup that started before a newer change leaves the vault dirty. */
  private changeSeq = 0;
  private persistChain: Promise<void> = Promise.resolve();
  private disposed = false;
  private ready = false;

  constructor(private readonly deps: AutoBackupDeps) {}

  private now() {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  getStatus(): AutoBackupStatus {
    const hasFolder = !!this.stored.folderUri;
    return {
      enabled: this.deps.isEnabled(),
      configured: hasFolder && this.hasKey,
      hasFolder,
      hasPassword: this.hasKey,
      folderLabel: this.stored.folderLabel,
      lastSuccessAt: this.stored.lastSuccessAt,
      lastAttemptAt: this.stored.lastAttemptAt,
      lastError: this.stored.lastError,
      dirty: this.stored.dirty,
      running: this.running,
      ready: this.ready,
    };
  }

  private isActive() {
    return this.deps.isEnabled() && !!this.stored.folderUri && this.hasKey;
  }

  /** Notifies only when something visible changed (each emit re-renders status subscribers). */
  private emit() {
    if (this.disposed) return;
    const next = this.getStatus();
    if (this.lastEmitted && sameStatus(this.lastEmitted, next)) return;
    this.lastEmitted = next;
    this.deps.onChange(next);
  }

  private persist() {
    const snapshot = { ...this.stored, files: [...this.stored.files] };
    this.persistChain = this.persistChain.then(() => saveAutoBackupState(snapshot));
    return this.persistChain;
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  async init() {
    this.stored = await loadAutoBackupState();
    if (typeof this.stored.hasKey === 'boolean') {
      // No Keystore decrypt at cold start: the key itself is only read by run().
      this.hasKey = this.stored.hasKey;
    } else {
      // Status from an older build: check the key once and remember the answer.
      try {
        this.hasKey = (await loadAutoBackupKeyRecord()) !== null;
        this.stored.hasKey = this.hasKey;
        void this.persist();
      } catch (error) {
        // Unknown for now: assume set up when a folder is (run() reports the truth).
        console.warn('Could not check the backup key', error);
        this.hasKey = !!this.stored.folderUri;
      }
    }
    if (this.stored.folderUri?.startsWith('ios-bookmark://') && !this.stored.folderLabel) {
      try {
        const refreshed = await loadBackup().refreshIosBackupFolderLabel(this.stored.folderUri);
        if (refreshed) {
          this.stored.folderLabel = refreshed;
          void this.persist();
        }
      } catch {
        // Ignore label refresh errors on init.
      }
    }
    this.ready = true;
    this.emit();
    this.maybeSchedule(true);
  }

  dispose() {
    this.disposed = true;
    this.clearTimer();
  }

  /** Call after any change to entries, values, history or imports (not pins or usage stamps). */
  markDirty() {
    this.changeSeq += 1;
    if (!this.deps.isEnabled()) return;
    if (!this.stored.dirty) {
      this.stored.dirty = true;
      void this.persist();
      this.emit();
    }
    this.maybeSchedule(false);
  }

  /** Re-evaluates after the enabled switch changed. */
  notifyEnabledChanged() {
    if (!this.deps.isEnabled()) this.clearTimer();
    this.emit();
    this.maybeSchedule(true);
  }

  notifyForeground() {
    this.maybeSchedule(true);
  }

  notifyUnlocked() {
    this.maybeSchedule(true);
  }

  /** The app left the foreground: back up now if something changed. Call before locking. */
  notifyBackground() {
    this.clearTimer();
    if (this.isActive() && this.stored.dirty) void this.run();
  }

  private maybeSchedule(allowImmediate: boolean) {
    if (!this.isActive() || !this.stored.dirty || this.deps.isLocked() || this.running) return;
    const last = this.stored.lastSuccessAt ? Date.parse(this.stored.lastSuccessAt) : 0;
    if (allowImmediate && (!last || this.now() - last > AUTO_BACKUP_STALE_MS)) {
      this.clearTimer();
      void this.run();
      return;
    }
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, AUTO_BACKUP_DEBOUNCE_MS);
  }

  /** Android: opens the folder picker. iOS: uses Documents/Backups. False when cancelled. */
  async chooseFolder(): Promise<boolean> {
    const files = loadBackup();
    let uri: string | null;
    try {
      uri = await files.pickBackupFolder();
    } catch (error) {
      console.warn('Failed to pick the backup folder', error);
      return false;
    }
    if (!uri) return false;
    if (uri !== this.stored.folderUri) {
      // Files in the old folder are no longer ours to rotate.
      this.stored.files = [];
    }
    this.stored.folderUri = uri;
    this.stored.folderLabel = files.folderLabelFromUri(uri);
    this.stored.lastError = null;
    this.stored.dirty = true;
    this.changeSeq += 1;
    await this.persist();
    this.emit();
    return true;
  }

  /** Derives the key once (slow) and stores it. The password itself is never kept. */
  async setPassword(password: string): Promise<boolean> {
    const backup = loadBackup();
    if (password.length < backup.MIN_BACKUP_PASSWORD_LENGTH) return false;
    const material = await backup.createBackupKeyMaterial(password);
    try {
      const record: AutoBackupKeyRecord = {
        key: backup.bytesToBase64(material.key),
        salt: backup.bytesToBase64(material.salt),
        iterations: material.iterations,
      };
      await saveAutoBackupKeyRecord(record);
    } catch (error) {
      console.warn('Failed to store the backup key', error);
      return false;
    } finally {
      material.key.fill(0);
    }
    this.hasKey = true;
    this.stored.hasKey = true;
    this.stored.lastError = null;
    this.stored.dirty = true;
    this.changeSeq += 1;
    await this.persist();
    this.emit();
    return true;
  }

  /** Deletes the stored key and stops all scheduling. False when the key couldn't be deleted. */
  async disable(): Promise<boolean> {
    this.clearTimer();
    try {
      await deleteAutoBackupKeyRecord();
    } catch (error) {
      console.warn('Failed to delete the backup key', error);
      return false;
    }
    this.hasKey = false;
    this.stored.hasKey = false;
    this.stored.lastError = null;
    await this.persist();
    this.emit();
    return true;
  }

  /** Runs a backup now. Resolves true on success (or nothing to back up); status holds the error otherwise. */
  async run(): Promise<boolean> {
    return (await this.runDetailed()) !== 'failed';
  }

  /** Like run(), but tells a written backup apart from an empty vault that wrote nothing. */
  runDetailed(): Promise<AutoBackupRunResult> {
    this.clearTimer();
    // A caller arriving mid-backup (e.g. setup right after enabling) waits for it.
    if (this.inFlight) return this.inFlight;
    if (this.deps.isLocked() || !this.isActive()) return Promise.resolve('failed');
    const promise = this.execute().finally(() => {
      this.inFlight = null;
    });
    this.inFlight = promise;
    return promise;
  }

  private async execute(): Promise<AutoBackupRunResult> {
    this.running = true;
    const seq = this.changeSeq;
    const attemptedAt = new Date(this.now());
    this.emit();
    let error: string | null = null;
    let skipped = false;
    let written: { uri: string; name: string } | null = null;
    let listing: string[] = [];
    try {
      const backup = loadBackup();
      const folder = this.stored.folderUri as string;
      let record: AutoBackupKeyRecord | null;
      try {
        record = await loadAutoBackupKeyRecord();
      } catch (e) {
        // Transient Keystore trouble: the key may well be there, so don't ask for setup.
        console.warn('Could not read the backup key', e);
        throw new Error('couldn’t read the backup key, try again');
      }
      if (!record) {
        this.hasKey = false;
        this.stored.hasKey = false;
        throw new Error('backup password missing');
      }
      try {
        listing = await backup.listBackupFolder(folder);
      } catch (e) {
        console.warn('Backup folder not accessible', e);
        throw new FolderError();
      }
      const read = await this.deps.readEntries();
      if (!read.ok) {
        const n = read.unreadable;
        if (read.fileFailed) throw new Error('an attached file couldn’t be read');
        throw new Error(`${n} ${n === 1 ? 'entry' : 'entries'} couldn’t be read`);
      }
      if (read.entries.length === 0) {
        // An empty backup would only push real ones out of the rotation.
        skipped = true;
      } else {
        const key = b64ToBytes(record.key);
        let text: string;
        try {
          const handled = (await this.deps.readHandledChanges?.().catch(() => [])) ?? [];
          const payload = JSON.stringify(
            backup.buildBackupPayload(read.entries, this.deps.appVersion, attemptedAt, handled),
          );
          const material = { key, salt: b64ToBytes(record.salt), iterations: record.iterations };
          text = read.attachments
            ? await backup.encryptBackupWithKey(payload, material, read.attachments)
            : await backup.encryptBackupWithKey(payload, material);
        } finally {
          key.fill(0);
        }
        read.entries.length = 0;
        const name = backup.autoBackupFileName(attemptedAt);
        try {
          written = { uri: await backup.writeAutoBackupFile(folder, name, text), name };
        } catch (e) {
          console.warn('Failed to write the automatic backup', e);
          throw new Error('couldn’t save the backup file');
        }
      }
    } catch (e) {
      error =
        e instanceof FolderError
          ? 'can’t reach the backup folder'
          : e instanceof Error && e.message
            ? e.message
            : 'couldn’t create the backup';
    }

    this.stored.lastAttemptAt = attemptedAt.toISOString();
    if (error) {
      this.stored.lastError = error;
    } else {
      this.stored.lastError = null;
      this.stored.dirty = this.changeSeq !== seq;
      if (written) {
        this.stored.lastSuccessAt = attemptedAt.toISOString();
        try {
          this.stored.files = await loadBackup().rotateAutoBackups(listing, [
            ...this.stored.files,
            written,
          ]);
        } catch (e) {
          console.warn('Failed to rotate automatic backups', e);
          this.stored.files = [...this.stored.files, written];
        }
      }
    }
    this.running = false;
    await this.persist();
    this.emit();
    // Changed again while running: back up after the usual quiet period.
    if (!error && this.stored.dirty) this.maybeSchedule(false);
    return error !== null ? 'failed' : skipped ? 'skipped' : 'saved';
  }
}
