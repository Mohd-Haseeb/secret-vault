import type { BackupVerifyResult } from '../backup/verify';
import type { BrowserChangesView } from './provider/useBrowserChanges';
import type { ImportPreview, ImportSource, ImportSummary } from '../import/types';
import type { IndexRecoveryOption } from '../storage/vaultStorage';
import {
  AutoBackupStatus,
  AutofillStatus,
  BackupImportResult,
  PasswordHealthReport,
  PasswordHistoryItem,
  PendingSave,
  SecretBundle,
  SecretDraft,
  SecretSummary,
  StatusMessage,
  TotpImportItem,
  TotpParams,
  HealthIssue,
  VaultGateStatus,
  VaultPasswordRequest,
  VaultPasswordResult,
  VaultSettings,
} from '../types';

/**
 * Vault data. Read it with `useVaultState(selector)` so a component re-renders
 * only when the part it selects changes (see VaultProvider).
 */
export type VaultState = {
  entries: SecretSummary[];
  /** Soft-deleted entries kept in Recently Deleted (auto-purged after 30 days). */
  trashedEntries: SecretSummary[];
  isLoading: boolean;
  /**
   * Set when the metadata index couldn't be read (e.g. a transient Keystore
   * error). `entries` is then empty but the vault is NOT: show this with a
   * Retry button (`retryLoad`) instead of the empty state. Backups, imports,
   * saves and autofill setup are refused meanwhile. Null when loaded fine.
   */
  loadError: string | null;
  /**
   * Index items that aren't valid entries (malformed metadata). They stay in
   * storage untouched but can't be listed; 0 normally.
   */
  skippedEntryCount: number;
  sessionLocked: boolean;
  /** Increments every time the vault locks; screens drop revealed values when it changes. */
  lockVersion: number;
  statusMessage: StatusMessage | null;
  /** The vault can lock: the phone has a screen lock or biometrics, or a vault password is set. */
  supportsRuntimeDeviceAuth: boolean;
  /** The optional vault password and its biometrics switch. */
  vaultGate: VaultGateStatus;
  /** Set while an action waits for the vault password (VaultPasswordPrompt); null otherwise. */
  passwordRequest: VaultPasswordRequest | null;
  settings: VaultSettings;
  autofill: AutofillStatus;
  hasPendingUndo: boolean;
  /** Label of the entry Undo would restore ("GitHub"), null when there's nothing to undo. */
  undoLabel: string | null;
  /**
   * Logins captured by the OS save flow, waiting for the user (oldest first).
   * Metadata only: passwords are read from the native store on demand.
   */
  pendingSaves: PendingSave[];
  /** Bumped by requestPendingSaveReview(); PendingSaveSheet un-snoozes when it changes. */
  pendingReviewRequest: number;
  /** Automatic encrypted backups: folder, last result, pending changes. */
  autoBackup: AutoBackupStatus;
  /**
   * Changes from the Chrome extension waiting for review (from the backup folder or a picked
   * file), without any values; null when there are none.
   */
  browserChanges: BrowserChangesView | null;
};

/**
 * Vault actions, from `useVaultActions()`. Every function is referentially
 * stable for the provider's lifetime, so passing them as props or effect
 * dependencies never causes extra renders.
 *
 * "Auth-gated" = prompts for device auth when settings.requireAuthOnReveal is on
 * (and the device supports it). "Always auth" = prompts whenever device auth is
 * available, regardless of that setting.
 */
export type VaultActions = {
  clearStatusMessage: () => void;
  /** Shows a toast (e.g. a failed "Open website"). */
  showStatusMessage: (message: StatusMessage) => void;
  /** Copies text with the same hidden-preview and auto-clear as secrets (e.g. a generated password). */
  copyText: (value: string, noun: string) => Promise<boolean>;
  /** Clears the "New" marker on an autofill-saved login (metadata only, no auth). */
  markEntryReviewed: (id: string) => Promise<void>;
  /**
   * Applies and persists. If saving fails the change is rolled back, an error
   * status is shown and it resolves false.
   */
  updateSettings: (patch: Partial<VaultSettings>) => Promise<boolean>;
  unlockVault: () => Promise<void>;
  /** Unlocks with the vault password. Also answers a pending `passwordRequest` while unlocked. */
  submitVaultPassword: (password: string) => Promise<VaultPasswordResult>;
  /** The user closed the password prompt: the waiting action is cancelled. */
  cancelPasswordRequest: () => void;
  /**
   * Sets or changes the vault password. Changing needs `current`; setting the first one needs
   * device auth when the phone has it. `ok: false` with `waitMs` 0 and a status message on failure.
   */
  setVaultPassword: (next: string, current?: string) => Promise<VaultPasswordResult>;
  /** Removes the vault password (needs it); the phone's own lock protects the vault again. */
  removeVaultPassword: (current: string) => Promise<VaultPasswordResult>;
  /** Turning biometrics on needs the vault password first, then a biometric prompt. */
  setVaultBiometrics: (enabled: boolean, password?: string) => Promise<VaultPasswordResult>;
  /**
   * iPhone lock screen, only while `vaultGate.eraseOffered`: after the phone's own prompt, deletes
   * everything (not backup files) and restarts the app. False when nothing or not all was erased.
   */
  eraseVault: () => Promise<boolean>;
  /**
   * Locks the vault now (e.g. a "Lock" button): drops revealed values, the
   * undo buffer and import data, and flushes pending activity stamps.
   */
  lockNow: () => void;
  /** Re-reads the metadata index after a failed load (`loadError`). */
  retryLoad: () => Promise<void>;
  /**
   * Recovers from a corrupt index (device auth first). The damaged index is kept
   * aside, never deleted; resolves true once the index was replaced and re-read.
   */
  recoverVaultIndex: (option: IndexRecoveryOption) => Promise<boolean>;
  /**
   * Creates or updates an entry. When the primary secret changes on an existing
   * entry, the old value is pushed to password history. `pendingSaveId` discards
   * that pending save after a successful save.
   */
  saveDraft: (
    draft: SecretDraft,
    options?: { pendingSaveId?: string },
  ) => Promise<boolean>;
  deleteSecret: (id: string) => Promise<boolean>;
  undoDelete: () => Promise<void>;
  /** Restores a soft-deleted entry from Recently Deleted back into the active vault. */
  restoreDeletedSecret: (id: string) => Promise<boolean>;
  /** Auth-gated. Permanently removes an entry and its SecureStore secrets from Recently Deleted. */
  permanentlyDeleteSecret: (id: string) => Promise<boolean>;
  /** Always auth. Permanently removes all entries in Recently Deleted. */
  emptyTrash: () => Promise<boolean>;
  /** Updates folder and/or adds tags across multiple entries in one index write. */
  batchUpdateEntries: (
    ids: readonly string[],
    patch: { collection?: string; addTags?: string[] },
  ) => Promise<boolean>;
  /** Auth-gated. Moves multiple entries to Recently Deleted in one batch; resolves count moved. */
  batchDeleteEntries: (ids: readonly string[]) => Promise<number>;
  /** Counts orphaned secrets found in aside/previous index snapshots whose values still exist. */
  scanOrphanedSecrets: () => Promise<number>;
  /** Always auth. Re-attaches orphaned secrets found in aside/previous index snapshots into the vault. */
  recoverOrphanedSecrets: () => Promise<number>;
  /** Auth-gated. Primary secret only. Records lastViewedAt. Resolves null on cancel/failure. */
  revealSecret: (id: string) => Promise<string | null>;
  /** Auth-gated. Primary secret + secret template fields + TOTP. Records lastViewedAt. */
  revealSecretBundle: (id: string) => Promise<SecretBundle | null>;
  /** Auth-gated. Copies the primary secret with auto-clear. Records lastCopiedAt. */
  copySecret: (id: string) => Promise<boolean>;
  /** Not auth-gated: the username is list metadata. Copies with auto-clear. */
  copyUsername: (id: string) => Promise<boolean>;
  /** Not auth-gated: non-secret template fields (card holder, expiry, SSID) are metadata. Copies with auto-clear. */
  copyField: (id: string, key: string) => Promise<boolean>;
  /** Auth-gated. Copies a secret template field (e.g. CVV) with auto-clear. */
  copySecretField: (id: string, key: string) => Promise<boolean>;
  /** Auth-gated. Copies the current 2FA code with auto-clear. */
  copyTotpCode: (id: string) => Promise<boolean>;
  /**
   * Auth-gated. Loads the TOTP parameters so the UI can render a live code
   * with `generateTotp` from vaultHelpers. Null on cancel/none.
   */
  revealTotp: (id: string) => Promise<TotpParams | null>;
  /**
   * Auth-gated, ONE prompt: 2FA parameters of every entry with a code, by id
   * (the Codes view). Null on cancel. Keep the result in component state only
   * and drop it when `lockVersion` changes.
   */
  revealAllTotp: () => Promise<Record<string, TotpParams> | null>;
  /**
   * Copies the current code for parameters already revealed by `revealAllTotp`
   * (no second prompt), with auto-clear. False if the entry has no 2FA.
   */
  copyTotpValue: (id: string, params: TotpParams) => Promise<boolean>;
  /** Auth-gated. Previous primary values, newest first. */
  loadPasswordHistory: (id: string) => Promise<PasswordHistoryItem[] | null>;
  /** Auth-gated. Copies a history value with auto-clear. */
  copyHistoryValue: (id: string, index: number) => Promise<boolean>;
  loadDraftForEditing: (entry: SecretSummary) => Promise<SecretDraft | null>;
  /** Metadata-only update: no auth prompt, does not change updatedAt. */
  togglePinned: (entry: SecretSummary) => Promise<boolean>;

  /**
   * Always auth. Decrypts every entry and analyzes weak / reused / old passwords.
   * Entries that can't be read are left out and counted in `unreadableCount`.
   */
  analyzePasswordHealth: () => Promise<PasswordHealthReport | null>;

  /** Dismisses (or restores) password-health warnings for one entry. Metadata only, no auth. */
  setHealthIgnored: (id: string, issues: HealthIssue[]) => Promise<boolean>;

  /** Auth-gated. Encrypts the picked file and attaches it. False on cancel/failure (status message). */
  addAttachment: (
    entryId: string,
    file: { uri: string; name: string; mime?: string },
  ) => Promise<boolean>;
  /**
   * Auth-gated. Decrypts an attachment to a temporary file for viewing or sharing and resolves
   * its file:// URI. Temporary files are deleted on lock and on launch.
   */
  openAttachment: (entryId: string, attachmentId: string) => Promise<string | null>;
  /** Auth-gated. Deletes an attachment for good (the UI confirms first). */
  removeAttachment: (entryId: string, attachmentId: string) => Promise<boolean>;

  /** Auth-gated. Marks one recovery code of a login as used, or unused again. */
  setRecoveryCodeUsed: (entryId: string, index: number, used: boolean) => Promise<boolean>;

  /**
   * Always auth. Adds 2FA codes from a Google Authenticator export: to existing logins
   * (`targetId`) or as new code-only logins. Null on cancel/failure.
   */
  importTotpAccounts: (
    items: readonly TotpImportItem[],
  ) => Promise<{ created: number; updated: number } | null>;

  /**
   * Always auth. Turning on copies cards into the native autofill store (needs autofill on);
   * turning off removes them. Resolves the resulting state.
   */
  setCardAutofillEnabled: (enabled: boolean) => Promise<boolean>;
  /** Turning on asks for the notification permission. Resolves the resulting state. */
  setExpiryReminders: (enabled: boolean) => Promise<boolean>;

  /**
   * Always auth. Merges duplicate logins (see `findDuplicateGroups`) into `keepId`: other passwords go
   * to its history; sites, tags, apps and notes are combined; the others are deleted (no undo).
   * Every value is read strictly first; false (status message) when any read fails, nothing changes.
   */
  mergeEntries: (keepId: string, otherIds: readonly string[]) => Promise<boolean>;

  /**
   * Always auth. Writes an encrypted backup (PBKDF2-SHA256 + AES-256-GCM) of
   * every entry, including history and 2FA secrets, to a cache file and
   * resolves its file:// URI for the share sheet. Null on cancel/failure, and
   * for an empty (or unreadable) vault: no 0-entry backup file is ever made.
   */
  exportBackup: (
    password: string,
    options?: { kdf?: 'pbkdf2' | 'argon2id' },
  ) => Promise<string | null>;
  /**
   * Decrypts and merges a backup file. Null on wrong password/corrupt file (status message explains).
   * `otherPassword` is tried only when the first one is wrong.
   */
  importBackup: (
    fileUri: string,
    password: string,
    otherPassword?: string,
  ) => Promise<BackupImportResult | null>;
  /**
   * Deletes an exported (or picked) file from the cache. `afterSharing` waits 10 minutes: the
   * share sheet closes as soon as an app is chosen, often before that app has read the file.
   */
  discardExportedBackup: (fileUri: string, options?: { afterSharing?: boolean }) => Promise<void>;

  /**
   * Automatic backups (see AGENTS.md "Automatic backups"). Setup order, also for
   * onboarding: chooseAutoBackupFolder() -> setAutoBackupPassword(pw) (turns the
   * feature on) -> runAutoBackupNow(). Read `autoBackup` from VaultState for status.
   *
   * Android: opens the system folder picker (the grant is persistable). iOS:
   * nothing to pick, resolves true with Documents/Backups (visible in Files).
   * False when the user cancels.
   */
  chooseAutoBackupFolder: () => Promise<boolean>;
  /**
   * Always auth (when a screen lock exists). Derives the backup key once (slow,
   * PBKDF2) and stores it; the password is never stored. Min 10 characters.
   * Also turns automatic backups on. False on cancel/failure (status message explains).
   */
  setAutoBackupPassword: (password: string) => Promise<boolean>;
  /**
   * Off deletes the stored key (the UI asks for confirmation first); on only
   * flips the switch, so a not-yet-configured vault still needs folder + password.
   */
  setAutoBackupEnabled: (enabled: boolean) => Promise<void>;
  /** Backs up now (no auth prompt) and shows a toast. True on success. False while locked. */
  runAutoBackupNow: () => Promise<boolean>;
  /**
   * Does this password match the one automatic backups use? Re-derives with the
   * stored salt and compares in constant time; no device auth (it reveals
   * nothing). Null when there is no stored key or it couldn't be read, or a
   * check is already running. A match records "checked now" for the reminder.
   */
  checkAutoBackupPassword: (password: string) => Promise<boolean | null>;
  /**
   * Decrypts a backup file in memory and reports its entry count and date.
   * Imports nothing; the caller still deletes the picker's cache copy.
   */
  verifyBackupFile: (fileUri: string, password: string) => Promise<BackupVerifyResult>;

  /**
   * Reads a plaintext export from another password manager (Google/Chrome, Apple,
   * Bitwarden, 1Password, LastPass, KeePass, Proton Pass, generic CSV) and parses
   * it. Nothing is saved; the parsed data is held inside the provider (never in
   * screen state) until commitImport / discardImportPreview / lock. Resolves a
   * preview with `source: null` when the format wasn't recognised (ask the user to
   * pick one and call again with `source`), or null on error (status message explains).
   */
  previewImport: (fileUri: string, source?: ImportSource) => Promise<ImportPreview | null>;
  /** Always auth. Saves the previewed items in one batch (skipping duplicates) and mirrors logins to autofill. */
  commitImport: () => Promise<ImportSummary | null>;
  /** Drops the parsed import and deletes the picked file's cache copy. */
  discardImportPreview: () => Promise<void>;

  /** Looks in the automatic-backup folder for a changes file from Chrome (quiet). */
  scanBrowserChanges: () => Promise<void>;
  /** Reads a changes file the user picked; the view may then ask for the backup password. */
  openBrowserChangesFile: (fileUri: string) => Promise<boolean>;
  /** Opens the changes file with the backup password. False when it's wrong. */
  unlockBrowserChanges: (password: string) => Promise<boolean>;
  /** Re-plans with the conflicts the user chose to apply anyway. */
  replanBrowserChanges: (include: string[]) => Promise<void>;
  /**
   * Always auth. Applies the ready changes plus the chosen conflicts; every other change in
   * the file is declined. Applied/declined ids go into the next backups for Chrome.
   */
  applyBrowserChanges: (include: string[]) => Promise<number | null>;
  /** Declines every change in the file. */
  discardBrowserChanges: () => Promise<void>;

  /**
   * Reveal-auth (per settings), then hands a Wi-Fi entry to the system's
   * "Save this network?" dialog. Shows the outcome as a toast; true when saved
   * or already saved.
   */
  joinWifiNetwork: (id: string) => Promise<boolean>;
  /**
   * Shares an already revealed Wi-Fi QR payload as a PNG through the share sheet
   * (Quick Share, AirDrop, messaging apps). The image contains the password; the
   * temp file is removed later, on lock and on launch.
   */
  shareWifiQrImage: (ssid: string, payload: string) => Promise<boolean>;

  /**
   * Converts a pending save into a NEW login draft (label, username, password,
   * website prefilled). Reads the password from the native store on demand.
   */
  draftFromPendingSave: (id: string) => Promise<SecretDraft | null>;
  /** The existing login (same website/app + same username, case-insensitive) a pending save matches, if any. */
  findPendingSaveMatch: (id: string) => SecretSummary | null;
  /**
   * Auth-gated. Replaces only the primary password of `entryId` with the pending
   * save's password (old value goes to history; 2FA, fields, etc. untouched),
   * then discards the pending save.
   */
  applyPendingSaveToEntry: (pendingId: string, entryId: string) => Promise<boolean>;
  /** Permanently discards a captured login (the UI should confirm first). */
  dismissPendingSave: (id: string) => Promise<void>;

  /**
   * Turning on requires device auth, then mirrors every login entry (has a
   * username or websites) into the native autofill store. Turning off wipes
   * that store. Resolves to the resulting enabled state.
   */
  setAutofillEnabled: (
    enabled: boolean,
    /** `discardPending`: the user chose "Turn off anyway"; deletes the waiting saved logins. */
    options?: { discardPending?: boolean },
  ) => Promise<boolean>;
  /** Number of captured logins still waiting (settled or not) in the last read. */
  getPendingSaveCount: () => number;
  /** Makes the pending-save sheet appear again even if the user snoozed or closed it. */
  requestPendingSaveReview: () => void;
  /** Re-reads whether Secret Vault is the selected system autofill service. */
  refreshAutofillStatus: () => Promise<void>;
  /** Opens the OS screen for choosing Secret Vault as the autofill service. */
  openAutofillSettings: () => Promise<void>;
  /**
   * Call right before deliberately leaving the app (system settings, a file or
   * folder picker, the share sheet, camera permission settings): the vault then
   * gets the settings-trip lock grace instead of locking immediately. Expires on
   * its own if the app doesn't leave within 10 s.
   */
  noteLeavingApp: () => void;
  /**
   * Opens the OS screen for switching to a different autofill service (e.g.
   * Google Password Manager). Does not change the in-app autofill setting.
   */
  chooseOtherAutofillService: () => Promise<void>;
  /**
   * Stops Secret Vault being the Android autofill service (in-app autofill
   * data is kept). Resolves true when it is no longer selected. Follow with
   * chooseOtherAutofillService() to let the user pick another service.
   */
  releaseAutofillService: () => Promise<boolean>;
  /** Opens Chrome's "Autofill services" setting for that installed channel. */
  openBrowserAutofillSettings: (packageName: string) => Promise<void>;
};

/** Public shape of `useVault()`: state and actions together (re-renders on any change). */
export type VaultContextValue = VaultState & VaultActions;
