import type { ImportPreview, ImportSource, ImportSummary } from '../import/types';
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
  TotpParams,
  VaultSettings,
} from '../types';

/**
 * Vault data. Read it with `useVaultState(selector)` so a component re-renders
 * only when the part it selects changes (see VaultProvider).
 */
export type VaultState = {
  entries: SecretSummary[];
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
  supportsRuntimeDeviceAuth: boolean;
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
  /** Automatic encrypted backups: folder, last result, pending changes. */
  autoBackup: AutoBackupStatus;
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
  /**
   * Applies and persists. If saving fails the change is rolled back, an error
   * status is shown and it resolves false.
   */
  updateSettings: (patch: Partial<VaultSettings>) => Promise<boolean>;
  unlockVault: () => Promise<void>;
  /**
   * Locks the vault now (e.g. a "Lock" button): drops revealed values, the
   * undo buffer and import data, and flushes pending activity stamps.
   */
  lockNow: () => void;
  /** Re-reads the metadata index after a failed load (`loadError`). */
  retryLoad: () => Promise<void>;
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

  /**
   * Always auth. Writes an encrypted backup (PBKDF2-SHA256 + AES-256-GCM) of
   * every entry, including history and 2FA secrets, to a cache file and
   * resolves its file:// URI for the share sheet. Null on cancel/failure, and
   * for an empty (or unreadable) vault: no 0-entry backup file is ever made.
   */
  exportBackup: (password: string) => Promise<string | null>;
  /** Decrypts and merges a backup file. Null on wrong password/corrupt file (status message explains). */
  importBackup: (fileUri: string, password: string) => Promise<BackupImportResult | null>;
  /** Deletes the exported cache file after sharing. */
  discardExportedBackup: (fileUri: string) => Promise<void>;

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
  setAutofillEnabled: (enabled: boolean) => Promise<boolean>;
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
