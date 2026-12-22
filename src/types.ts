/**
 * Entry templates. Older entries have no `kind`: treat them as 'login' when they
 * have a username or websites, else 'secret' (see `resolveEntryKind`).
 */
export type EntryKind =
  | 'login'
  | 'card'
  | 'wifi'
  | 'apiKey'
  | 'sshKey'
  | 'bank'
  | 'identity'
  | 'note'
  | 'secret'
  | 'passkey';

/**
 * A named template field. Non-secret fields (card holder, expiry, Wi-Fi SSID…)
 * live in list metadata; secret fields (CVV, PIN…) live in secure storage.
 */
export type EntryField = {
  /** Stable key within the template, e.g. 'holder', 'expiry', 'cvv', 'ssid'. */
  key: string;
  label: string;
  value: string;
};

/**
 * A file attached to an entry. The bytes are encrypted on disk with a key of their own (kept in
 * secure storage, never here); this is only what the list needs to show it.
 */
export type AttachmentMeta = {
  id: string;
  name: string;
  mime: string;
  /** Size of the original file in bytes. */
  size: number;
  addedAt: string;
};

export type SecretSummary = {
  id: string;
  label: string;
  notes?: string;
  tags: string[];
  collection?: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  /**
   * Login username or email. Optional: entries saved before login fields
   * existed (and non-login secrets) simply omit it.
   */
  username?: string;
  /**
   * Normalized web domains ("github.com") or Android package names
   * ("com.instagram.android") this login belongs to. Used for autofill
   * matching. Optional for backward compatibility.
   */
  websites?: string[];
  /**
   * Verified apps: Android package (one of `websites`) -> base64url SHA-256 of its signing
   * certificate(s). Native autofill fills the login only into an app that still presents one.
   * Optional; old entries without it match by package name until the user confirms (TOFU).
   */
  appCerts?: Record<string, string[]>;

  // ---- added in the templates/TOTP/history round; all optional for old data ----
  kind?: EntryKind;
  /** Non-secret template fields, in display order. */
  fields?: EntryField[];
  /** Keys of secret template fields stored in secure storage (values never in metadata). */
  secretFieldKeys?: string[];
  /** A TOTP (2FA) secret is stored for this entry. */
  hasTotp?: boolean;
  /**
   * A login kept for its 2FA code only: no password saved (the password lives
   * elsewhere). Only set on logins with `hasTotp`. Optional, additive.
   */
  codeOnly?: boolean;
  /** When the primary secret value last changed (ISO). Falls back to createdAt. */
  passwordChangedAt?: string;
  /** Number of previous secret values kept in history. */
  historyCount?: number;
  lastViewedAt?: string;
  lastCopiedAt?: string;
  lastAutofilledAt?: string;
  /**
   * Created by a one-tap autofill save and not opened or edited since: the list shows a
   * "New" marker. Not secret; optional and additive (not part of backups).
   */
  needsReview?: boolean;
  /** Files attached to this entry (metadata only). Optional, additive. */
  attachments?: AttachmentMeta[];
  /**
   * Password-health warnings the user dismissed for this entry. Cleared when the password
   * changes. Optional, additive.
   */
  healthIgnored?: HealthIssue[];
  /**
   * Soft-deleted timestamp (ISO). Present only while the entry is in Recently Deleted
   * (Trash); omitted on active entries. Purged permanently after 30 days.
   */
  deletedAt?: string;
};

export type SecretDraft = {
  id?: string;
  createdAt?: string;
  label: string;
  secret: string;
  notes: string;
  tags: string;
  collection: string;
  /** Free text; empty string when unused. */
  username: string;
  /** Comma/space separated domains, URLs or Android package names. */
  websites: string;
  /** Verified apps carried through the editor; pruned to `websites` on save. */
  appCerts?: Record<string, string[]>;
  kind: EntryKind;
  /** Non-secret template fields. */
  fields: EntryField[];
  /** Secret template fields (values are secret). */
  secretFields: EntryField[];
  /** otpauth:// URI or bare base32 secret; '' when none. */
  totp: string;
};

/** Everything secret about one entry, as loaded after auth. */
export type SecretBundle = {
  secret: string;
  secretFields: EntryField[];
  /** Normalized otpauth:// URI, or null. */
  totp: string | null;
};

export type PasswordHistoryItem = {
  value: string;
  /** When this value was replaced (ISO). */
  replacedAt: string;
};

export type TotpAlgorithm = 'SHA1' | 'SHA256' | 'SHA512';

export type TotpParams = {
  /** Base32 secret, uppercase, no padding/spaces. */
  secret: string;
  algorithm: TotpAlgorithm;
  digits: 6 | 7 | 8;
  /** Seconds. */
  period: number;
  issuer?: string;
  account?: string;
};

export type HealthIssue = 'weak' | 'common' | 'reused' | 'old';

export type PasswordHealthReport = {
  generatedAt: string;
  /** Entries considered (those with a primary secret that is a password: logins, wifi, secrets). */
  checkedCount: number;
  weak: { id: string; score: PasswordStrength['score'] }[];
  /** Passwords found in the bundled list of common leaked passwords (offline check, not a live breach lookup). */
  common: string[];
  /** Groups of entry ids sharing the same password (each group has 2+ ids). */
  reused: string[][];
  /** Password unchanged for more than a year. */
  old: { id: string; changedAt: string }[];
  /** Logins with websites but no 2FA secret stored (informational). */
  withoutTotp: string[];
  /** Payment cards (60 days ahead) and ID documents (180 days) that are expired or expiring. */
  expiringCards?: { id: string; expiry: string; expired: boolean }[];
  /** API keys whose secret has not been rotated for over a year. */
  oldApiKeys?: { id: string; changedAt: string }[];
  /** 0–100 overall score for display. */
  score: number;
  /**
   * Password entries whose value couldn't be read from secure storage; they are
   * left out of the analysis (optional for older callers; 0 when all were read).
   */
  unreadableCount?: number;
};

export type BackupImportResult = {
  imported: number;
  /** Entries whose id already existed and were left untouched. */
  skippedExisting: number;
  /** Imported entries whose label collided and were renamed. */
  renamed: number;
  /** Attached files left out: missing or damaged in the backup. */
  filesFailed: number;
  /** Attached files left out: over the limit for all files together. */
  filesOverLimit: number;
  /** Entries left out because they are damaged in the backup; absent when there are none. */
  entriesDamaged?: number;
};

export type SortMode = 'updated' | 'alphabetical' | 'created';

export type LockTimeoutOption = 'immediate' | '15s' | '30s' | '60s';

export type ClipboardTimeoutOption = '15s' | '45s' | '90s';

export type VaultSettings = {
  lockTimeout: LockTimeoutOption;
  clipboardTimeout: ClipboardTimeoutOption;
  requireAuthOnReveal: boolean;
  blockScreenshots: boolean;
  /**
   * Opt-in: mirror login entries (username + password + websites) into the
   * native Android autofill store. Defaults to false.
   */
  autofillEnabled: boolean;
  /** After autofilling a login that has 2FA, copy the current code. Default true. */
  autofillCopyTotp: boolean;
  /** Offer "Save to Secret Vault?" after signing in with a new login. Default true. */
  autofillOfferSave: boolean;
  /**
   * Automatic encrypted backups to a folder the user chose. Default false for
   * existing users; onboarding turns it on for new installs.
   */
  autoBackupEnabled: boolean;
  /**
   * Opt-in: also copy payment cards (number, expiry, name, security code; never the PIN) into
   * the native Android autofill store. Only matters while autofill is on. Default false.
   */
  autofillCards: boolean;
  /** Opt-in: a local, value-free notification before cards and IDs expire. Default false. */
  expiryReminders: boolean;
};

/**
 * The optional vault password (docs/VAULT_PASSWORD.md). `unreadable`: the stored record couldn't
 * be read, so the vault stays locked until a retry works.
 */
export type VaultGateStatus = {
  password: 'off' | 'on' | 'unreadable';
  /**
   * `changed`: fingerprints or faces were added or removed since biometrics were turned on, so
   * only the password works until they are turned on again.
   */
  biometrics: 'off' | 'on' | 'changed';
  /** This phone has strong biometrics enrolled that could be turned on. */
  biometricsAvailable: boolean;
  /**
   * iPhone only: the lock screen may offer to erase everything (many wrong tries, or an unreadable
   * record). The Keychain outlives the app, so reinstalling wouldn't get a locked-out owner back in.
   */
  eraseOffered: boolean;
};

/** Outcome of typing the vault password. `waitMs` > 0: too many wrong tries, wait that long. */
export type VaultPasswordResult = {
  ok: boolean;
  waitMs: number;
  /** The change was made, but something around it (autofill) needs the user's attention. */
  warning?: string;
};

/** An action is waiting for the vault password (VaultPasswordPrompt shows it). */
export type VaultPasswordRequest = { id: number; message: string };

/** One account from a Google Authenticator export, chosen for import. */
export type TotpImportItem = {
  params: TotpParams;
  /** Add the code to this existing login; null creates a new code-only login. */
  targetId: string | null;
  /** Name for a new login. */
  label: string;
};

/** Non-sensitive status of automatic backups (see src/vault/autoBackupController.ts). */
export type AutoBackupStatus = {
  /** The switch (settings.autoBackupEnabled). */
  enabled: boolean;
  /** A backup folder and a derived key are both present. */
  configured: boolean;
  hasFolder: boolean;
  hasPassword: boolean;
  /** Human-readable folder name, e.g. "Documents › Backups". */
  folderLabel: string | null;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  /** Short reason the last attempt failed ("can’t reach the backup folder"), else null. */
  lastError: string | null;
  /** Something changed since the last successful backup. */
  dirty: boolean;
  running: boolean;
  /** Stored status has been read (false for a moment at startup; don't show setup nudges before). */
  ready: boolean;
};

export type StatusTone = 'error' | 'success' | 'info';

export type StatusMessage = {
  tone: StatusTone;
  text: string;
  /** When set, the toast offers "View" and opens this entry's detail. */
  entryId?: string;
};

/** Live state of the OS autofill integration, as seen by the app. */
export type AutofillStatus = {
  /** The native autofill module exists on this platform/build. */
  supported: boolean;
  /** Secret Vault is the selected system autofill / credential provider. */
  serviceSelected: boolean;
  /**
   * Installed Chrome channels. Chrome 135+ ignores Android autofill services
   * unless "Autofill using another service" is on (mode "on").
   */
  browsers: BrowserAutofillStatus[];
};

export type BrowserAutofillStatus = {
  packageName: string;
  /** "Chrome", "Chrome Beta", ... */
  name: string;
  /** "unknown" = older Chrome that does not report it. */
  mode: 'on' | 'off' | 'unknown';
};

/**
 * A login captured by the OS autofill save flow, waiting for the user to accept.
 * Metadata only: the captured password stays in the encrypted native store and
 * is read on demand when the user saves or applies it (never kept in state).
 */
export type PendingSave = {
  id: string;
  username: string;
  /** Normalized web domain when captured in a browser. */
  webDomain?: string;
  /** Requesting app package when not a browser. */
  packageName?: string;
  /** Human label for the site/app ("github.com", "Instagram"). */
  displayName: string;
  /** Epoch ms. */
  createdAt: number;
  /**
   * Credential id the native store already saved this login to (one-tap save whose
   * copy into the vault failed). Resolving the pending save reconciles that native copy.
   */
  targetId?: string;
  /** Signer certs captured with an app login (package -> SHA-256 base64url); carried into the entry. */
  appCerts?: Record<string, string[]>;
};

export type PasswordOptions = {
  length: number;
  uppercase: boolean;
  lowercase: boolean;
  numbers: boolean;
  symbols: boolean;
};

export type PasswordStrength = {
  /** 0 (very weak) .. 4 (very strong) */
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
};
