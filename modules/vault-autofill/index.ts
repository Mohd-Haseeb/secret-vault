import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

/**
 * JS API for the local `vault-autofill` Expo module (Android; iOS when built
 * with IOS_AUTOFILL=1).
 *
 * Every function is safe to call on iOS, web, Expo Go and in Jest: when the
 * native module is missing they no-op / report "unsupported", so callers never
 * need platform checks of their own.
 */

export type AutofillCredential = {
  id: string;
  label: string;
  username: string;
  password: string;
  /** Normalized domains ("github.com") and/or Android package names. */
  websites: string[];
  /** otpauth:// URI when the login has 2FA, else omitted. */
  totp?: string;
  /** Android package -> base64url SHA-256 signing certs the app must present to be filled. */
  appCerts?: Record<string, string[]>;
};

/** An installed launcher app (Android). */
export type LaunchableApp = {
  packageName: string;
  label: string;
};

/** The user accepted "Remember this app?" natively; copy `certs` into the entry's metadata. */
export type VerifiedAppEvent = {
  /** Credential (vault entry) id. */
  id: string;
  packageName: string;
  certs: string[];
  /** Epoch ms. */
  at: number;
};

/** A login captured by the OS save flow (mirrors PendingSave in src/types.ts). */
export type NativePendingSave = {
  id: string;
  username: string;
  password: string;
  webDomain?: string;
  packageName?: string;
  displayName: string;
  createdAt: number;
  /**
   * Set when the service already saved this login natively (one-tap "Save"): the
   * credential id it was written to, a new `secret_<uuid>` or an existing login. JS
   * copies it into the vault under that id without asking. Absent (null from Android)
   * for captures that need review in the app (embedded WebViews).
   */
  targetId?: string | null;
  /**
   * For a one-tap save captured in an app: SHA-256 (base64url) of the app's current signers,
   * keyed by package, as stored natively with the login. JS copies it into the entry's
   * `appCerts` so the app id stays classified as an app and the mirror keeps the binding.
   */
  appCerts?: Record<string, string[]> | null;
};

export type AutofillUsageEvent = {
  /** Credential id that was filled. */
  id: string;
  /** Epoch ms. */
  at: number;
};

/**
 * A passkey held by the native Credential Manager provider (Android 14+).
 * `privateKey` is the PKCS#8 EC P-256 key (standard base64) so the JS vault, the
 * source of truth that gets backed up, can store it. Treat it like a password.
 */
export type NativePasskey = {
  /** Native uuid. The vault entry for this passkey is keyed by it. */
  id: string;
  rpId: string;
  rpName?: string;
  userName: string;
  userDisplayName?: string;
  /** user.id from the registration request, base64url. */
  userHandle: string;
  /** Credential id, base64url. */
  credentialId: string;
  /** PKCS#8 private key, base64. */
  privateKey: string;
  /** Epoch ms. */
  createdAt: number;
  /** Epoch ms. */
  lastUsedAt?: number;
  /** Native-app passkeys: only this package with this signing cert can use it. */
  appPackage?: string;
  /** base64url (no padding) SHA-256 of the creating app's signing certificate. */
  appCertSha256?: string;
  /** Browser-created passkeys: the origin the privileged browser reported. */
  origin?: string;
};

/** Chrome's "Autofill using another service" state for one installed channel. */
export type BrowserAutofillMode = {
  packageName: string;
  name: string;
  /** "unknown" = older Chrome that does not report it. */
  mode: 'on' | 'off' | 'unknown';
};

export type AutofillOptions = {
  copyTotpAfterFill: boolean;
  offerSave: boolean;
  /** The app's Autofill switch; while false the Android service offers and saves nothing. */
  enabled?: boolean;
};

/** A Wi-Fi network to hand to the system's "save network" flow. */
export type WifiNetwork = {
  ssid: string;
  password: string;
  /** Same values as the Wi-Fi template: WPA (WPA/WPA2/WPA3), WEP or nopass. */
  security: 'WPA' | 'WEP' | 'nopass';
  hidden?: boolean;
};

/**
 * saved: the system saved it (the phone joins when in range);
 * exists: already saved; cancelled: the user said no;
 * unsupported: this phone/build can't add it (Android < 11, WEP on Android, bad passphrase);
 * failed: the system refused for another reason.
 */
export type WifiJoinResult = 'saved' | 'exists' | 'cancelled' | 'unsupported' | 'failed';

type NativeVaultAutofill = {
  isSupported(): boolean;
  canAddWifiNetwork?(): boolean;
  addWifiNetwork?(network: WifiNetwork): Promise<WifiJoinResult>;
  isServiceSelected(): Promise<boolean>;
  openSettings(): Promise<boolean>;
  openServicePicker?(): Promise<boolean>;
  disableService?(): Promise<boolean>;
  getBrowserAutofillModes?(): Promise<BrowserAutofillMode[]>;
  openBrowserAutofillSettings?(packageName: string): Promise<boolean>;
  replaceAll(credentials: AutofillCredential[]): Promise<void>;
  upsert(credential: AutofillCredential): Promise<void>;
  upsertMany?(credentials: AutofillCredential[]): Promise<void>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
  copySensitive(text: string, clearAfterMs: number): Promise<boolean>;
  clearSensitive?(): Promise<boolean>;
  setOptions(options: AutofillOptions): Promise<void>;
  getPendingSaves(): Promise<NativePendingSave[]>;
  /** Metadata only (no passwords); rejects on a native read failure. */
  listPendingSaves?(): Promise<NativePendingSaveMeta[]>;
  /** One captured password; null when that pending save is gone; rejects on a read failure. */
  getPendingSavePassword?(id: string): Promise<string | null>;
  discardPendingSave(id: string): Promise<void>;
  getSaveExclusions?(): Promise<string[]>;
  addSaveExclusion?(value: string): Promise<boolean>;
  removeSaveExclusion?(value: string): Promise<boolean>;
  consumeUsageEvents(): Promise<AutofillUsageEvent[]>;
  listLaunchableApps?(): Promise<LaunchableApp[]>;
  getAppSigningCertHashes?(packageName: string): Promise<string[]>;
  consumeVerifiedAppEvents?(): Promise<VerifiedAppEvent[]>;
  isCredentialProviderSupported?(): boolean;
  isCredentialProviderEnabled?(): Promise<boolean>;
  openCredentialProviderSettings?(): Promise<boolean>;
  getUnsyncedPasskeys?(): Promise<NativePasskey[]>;
  markPasskeysSynced?(ids: string[]): Promise<void>;
  upsertPasskeys?(passkeys: NativePasskey[]): Promise<void>;
  removePasskey?(id: string): Promise<void>;
  deriveKeyPbkdf2(
    password: string,
    saltBase64: string,
    iterations: number,
  ): Promise<string>;
  /** Missing in builds made before native Argon2id existed. */
  deriveKeyArgon2id?(
    password: string,
    saltBase64: string,
    t: number,
    m: number,
    p: number,
  ): Promise<string>;
  pickBackupFolder?(): Promise<{ uri: string; label: string } | null>;
  getBackupFolderLabel?(): Promise<string | null>;
  listBackupFolder?(): Promise<string[]>;
  writeBackupFile?(name: string, content: string): Promise<string>;
  deleteBackupFile?(uriOrName: string): Promise<boolean>;
};

const native =
  Platform.OS === 'android' || Platform.OS === 'ios'
    ? requireOptionalNativeModule<NativeVaultAutofill>('VaultAutofill')
    : null;

/** True on Android 8+ native builds that include the module. */
export function isAutofillSupported(): boolean {
  try {
    return native?.isSupported() ?? false;
  } catch {
    return false;
  }
}

/** Whether Secret Vault is currently the system autofill service. */
export async function isAutofillServiceSelected(): Promise<boolean> {
  if (!native) return false;
  try {
    return await native.isServiceSelected();
  } catch {
    return false;
  }
}

/** Opens the system "choose autofill service" screen. Resolves false if it could not be opened. */
export async function openAutofillSettings(): Promise<boolean> {
  if (!native) return false;
  try {
    return await native.openSettings();
  } catch {
    return false;
  }
}

/**
 * Opens the screen where the user picks a different autofill service (e.g.
 * Google). Android 14+: "Passwords, passkeys & autofill". Older: releases the
 * selection and shows the system picker. Resolves false if nothing opened.
 */
export async function openAutofillServicePicker(): Promise<boolean> {
  if (!native?.openServicePicker) return false;
  try {
    return await native.openServicePicker();
  } catch {
    return false;
  }
}

/**
 * Releases Secret Vault as the system autofill service (Android is left with
 * no service until the user picks one). Resolves true when it is no longer selected.
 */
export async function disableAutofillService(): Promise<boolean> {
  if (!native?.disableService) return false;
  try {
    return await native.disableService();
  } catch {
    return false;
  }
}

/** Installed Chrome channels and whether each forwards forms to Android autofill. */
export async function getBrowserAutofillModes(): Promise<BrowserAutofillMode[]> {
  if (!native?.getBrowserAutofillModes) return [];
  try {
    return await native.getBrowserAutofillModes();
  } catch {
    return [];
  }
}

/** Opens Chrome's autofill-services setting for `packageName`. */
export async function openBrowserAutofillSettings(packageName: string): Promise<boolean> {
  if (!native?.openBrowserAutofillSettings) return false;
  try {
    return await native.openBrowserAutofillSettings(packageName);
  } catch {
    return false;
  }
}

/** Replaces the whole native autofill store with `credentials`. */
export async function replaceAutofillCredentials(
  credentials: AutofillCredential[],
): Promise<void> {
  if (!native) return;
  await native.replaceAll(credentials);
}

export async function upsertAutofillCredential(
  credential: AutofillCredential,
): Promise<void> {
  if (!native) return;
  await native.upsert(credential);
}

/** Adds or replaces several credentials with one native index write (backup import). */
export async function upsertAutofillCredentials(
  credentials: AutofillCredential[],
): Promise<void> {
  if (!native || credentials.length === 0) return;
  if (native.upsertMany) {
    await native.upsertMany(credentials);
    return;
  }
  for (const credential of credentials) {
    await native.upsert(credential);
  }
}

export async function removeAutofillCredential(id: string): Promise<void> {
  if (!native) return;
  await native.remove(id);
}

/** Wipes every credential (and the encryption key) from the native store. */
export async function clearAutofillCredentials(): Promise<void> {
  if (!native) return;
  await native.clear();
}

/**
 * Copies `text` marked as sensitive (hidden from the Android 13+ clipboard
 * preview) and schedules a native clear after `clearAfterMs`, which keeps
 * working while the app is in the background, unlike JS timers.
 *
 * Resolves false when unsupported so the caller can fall back to expo-clipboard.
 */
export async function copySensitiveText(
  text: string,
  clearAfterMs: number,
): Promise<boolean> {
  if (!native) return false;
  try {
    return await native.copySensitive(text, clearAfterMs);
  } catch {
    return false;
  }
}

/**
 * Immediately clears any sensitive clip owned/scheduled by the native module
 * and cancels its pending background clear timer.
 */
export async function clearSensitiveClipboard(): Promise<boolean> {
  if (!native?.clearSensitive) return false;
  try {
    return await native.clearSensitive();
  } catch {
    return false;
  }
}

/** Native autofill behaviour toggles (persisted natively). */
export async function setAutofillOptions(options: AutofillOptions): Promise<void> {
  if (!native) return;
  try {
    await native.setOptions(options);
  } catch {
    // Older native builds without options: ignore.
  }
}

/** A pending save without its password (see listPendingSaves). */
export type NativePendingSaveMeta = Omit<NativePendingSave, 'password'>;

/**
 * Pending saves WITHOUT passwords, strict: rejects when the native store can't be read, so
 * callers can tell "none" from "couldn't read" (autofill-off settle must not wipe on a read
 * failure). Older native builds without `listPendingSaves` fall back to the full list with
 * the passwords dropped here (still strict). [] without the native module (web, Expo Go, Jest).
 */
export async function listPendingSaves(): Promise<NativePendingSaveMeta[]> {
  if (!native) return [];
  if (native.listPendingSaves) {
    return await native.listPendingSaves();
  }
  const full = await native.getPendingSaves();
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return full.map(({ password, ...meta }) => meta);
}

/** The captured password of one pending save; null when it is gone. Rejects on a read failure. */
export async function getPendingSavePassword(id: string): Promise<string | null> {
  if (!native) return null;
  if (native.getPendingSavePassword) {
    return await native.getPendingSavePassword(id);
  }
  const full = await native.getPendingSaves();
  const password = full.find((item) => item.id === id)?.password;
  return typeof password === 'string' ? password : null;
}

/**
 * Logins captured by the OS "save password" flow, oldest first, WITH passwords; [] on any
 * failure. Prefer listPendingSaves + getPendingSavePassword.
 */
export async function getPendingSaves(): Promise<NativePendingSave[]> {
  if (!native) return [];
  try {
    return await native.getPendingSaves();
  } catch {
    return [];
  }
}

export async function discardPendingSave(id: string): Promise<void> {
  if (!native) return;
  try {
    await native.discardPendingSave(id);
  } catch {
    // Nothing to discard.
  }
}

/**
 * Sites and apps the user chose "Never" for in the save prompt (Android). Typed strings:
 * "web:example.com" (covers subdomains) or "app:com.example.app". Stored encrypted natively
 * and forgotten when autofill is turned off. Only affects saving; filling is unchanged.
 */
export async function getSaveExclusions(): Promise<string[]> {
  if (!native?.getSaveExclusions) return [];
  try {
    return await native.getSaveExclusions();
  } catch {
    return [];
  }
}

export async function addSaveExclusion(value: string): Promise<boolean> {
  if (!native?.addSaveExclusion) return false;
  try {
    return await native.addSaveExclusion(value);
  } catch {
    return false;
  }
}

export async function removeSaveExclusion(value: string): Promise<boolean> {
  if (!native?.removeSaveExclusion) return false;
  try {
    return await native.removeSaveExclusion(value);
  } catch {
    return false;
  }
}

/** Returns and clears the "credential X was autofilled at T" events recorded natively. */
export async function consumeAutofillUsageEvents(): Promise<AutofillUsageEvent[]> {
  if (!native) return [];
  try {
    return await native.consumeUsageEvents();
  } catch {
    return [];
  }
}

/** Installed apps with a launcher icon, sorted by name. [] off Android and in Expo Go. */
export async function listLaunchableApps(): Promise<LaunchableApp[]> {
  if (!native?.listLaunchableApps) return [];
  try {
    return (await native.listLaunchableApps()) ?? [];
  } catch {
    return [];
  }
}

/** base64url SHA-256 of the app's current signing certificate(s); [] when unknown. */
export async function getAppSigningCertHashes(packageName: string): Promise<string[]> {
  if (!native?.getAppSigningCertHashes || !packageName.trim()) return [];
  try {
    return (await native.getAppSigningCertHashes(packageName)) ?? [];
  } catch {
    return [];
  }
}

/** Returns and clears the "user remembered app X for login Y" events recorded natively. */
export async function consumeVerifiedAppEvents(): Promise<VerifiedAppEvent[]> {
  if (!native?.consumeVerifiedAppEvents) return [];
  try {
    return (await native.consumeVerifiedAppEvents()) ?? [];
  } catch {
    return [];
  }
}

/**
 * Whether this phone can use Secret Vault as a Credential Manager provider
 * (passkeys and passwords in the system sign-in sheet): Android 14+ native builds.
 */
export function isCredentialProviderSupported(): boolean {
  try {
    return native?.isCredentialProviderSupported?.() ?? false;
  } catch {
    return false;
  }
}

/** Whether the user has turned Secret Vault on as a credential provider. False when unknown. */
export async function isCredentialProviderEnabled(): Promise<boolean> {
  if (!native?.isCredentialProviderEnabled) return false;
  try {
    return await native.isCredentialProviderEnabled();
  } catch {
    return false;
  }
}

/** Opens the system "Passwords, passkeys & autofill" screen. Resolves false if nothing opened. */
export async function openCredentialProviderSettings(): Promise<boolean> {
  if (!native?.openCredentialProviderSettings) return false;
  try {
    return await native.openCredentialProviderSettings();
  } catch {
    return false;
  }
}

/**
 * Passkeys created natively (via the system sign-in sheet) that the vault has not
 * confirmed yet, with their private keys. Store them as vault entries first, then
 * call {@link markPasskeysSynced}. Calling this twice returns them twice, so a
 * crash in between loses nothing.
 */
export async function getUnsyncedPasskeys(): Promise<NativePasskey[]> {
  if (!native?.getUnsyncedPasskeys) return [];
  // Deliberately rethrows: a failed read must not look like "nothing to sync",
  // because the vault clears the native store (and its passkeys) after a sync.
  return native.getUnsyncedPasskeys();
}

/** Confirms the vault stored these passkeys. Resolves false if the native call failed (retry later). */
export async function markPasskeysSynced(ids: string[]): Promise<boolean> {
  if (!native?.markPasskeysSynced || ids.length === 0) return true;
  try {
    await native.markPasskeysSynced(ids);
    return true;
  } catch {
    return false;
  }
}

/** Pushes vault passkeys into the native store (restore, or autofill switched back on). */
export async function upsertNativePasskeys(passkeys: NativePasskey[]): Promise<void> {
  if (!native?.upsertPasskeys || passkeys.length === 0) return;
  await native.upsertPasskeys(passkeys);
}

export async function removeNativePasskey(id: string): Promise<void> {
  if (!native?.removePasskey) return;
  await native.removePasskey(id);
}

/**
 * PBKDF2-HMAC-SHA256 via the platform crypto library. Resolves the derived
 * 32-byte key as base64, or null when unavailable (caller falls back to JS).
 */
export async function deriveKeyPbkdf2Native(
  password: string,
  saltBase64: string,
  iterations: number,
): Promise<string | null> {
  if (!native?.deriveKeyPbkdf2) return null;
  try {
    return await native.deriveKeyPbkdf2(password, saltBase64, iterations);
  } catch {
    return null;
  }
}

/**
 * Whether this build has a native Argon2id (Android only: Bouncy Castle). The pure-JS
 * fallback is far too slow on Hermes to offer Argon2id exports without it, so iOS can
 * restore v2 backups (slowly, in JS) but not create them.
 */
export function hasNativeArgon2id(): boolean {
  return typeof native?.deriveKeyArgon2id === 'function';
}

/**
 * Argon2id (v1.3), 32-byte key, base64; `m` in KiB. Null when unavailable or the native
 * side refused (unsupported parameters, out of memory), so callers fall back to JS.
 */
export async function deriveKeyArgon2idNative(
  password: string,
  saltBase64: string,
  t: number,
  m: number,
  p: number,
): Promise<string | null> {
  if (!native?.deriveKeyArgon2id) return null;
  try {
    return await native.deriveKeyArgon2id(password, saltBase64, t, m, p);
  } catch {
    return null;
  }
}

/**
 * Whether "Join on this phone" can work here: Android 11+, or an iOS build made
 * with IOS_WIFI_JOIN=1. False on web, Expo Go and in Jest.
 */
export function canAddWifiNetwork(): boolean {
  try {
    return native?.canAddWifiNetwork?.() ?? false;
  } catch {
    return false;
  }
}

/** Asks the system to save a Wi-Fi network (it shows its own confirmation). */
export async function addWifiNetwork(network: WifiNetwork): Promise<WifiJoinResult> {
  if (!native?.addWifiNetwork) return 'unsupported';
  try {
    return await native.addWifiNetwork(network);
  } catch {
    return 'failed';
  }
}

/**
 * iOS security-scoped folder picker for automatic backups (iCloud Drive, Proton Drive,
 * On My iPhone, etc.). Null on Android/Expo Go/Jest or when cancelled.
 */
export async function pickIosBackupFolder(): Promise<{ uri: string; label: string } | null> {
  if (Platform.OS !== 'ios' || !native?.pickBackupFolder) return null;
  try {
    return (await native.pickBackupFolder()) ?? null;
  } catch {
    return null;
  }
}

export async function getIosBackupFolderLabel(): Promise<string | null> {
  if (Platform.OS !== 'ios' || !native?.getBackupFolderLabel) return null;
  try {
    return (await native.getBackupFolderLabel()) ?? null;
  } catch {
    return null;
  }
}

export async function listIosBackupFolder(): Promise<string[] | null> {
  if (Platform.OS !== 'ios' || !native?.listBackupFolder) return null;
  return await native.listBackupFolder();
}

export async function writeIosBackupFile(name: string, content: string): Promise<string | null> {
  if (Platform.OS !== 'ios' || !native?.writeBackupFile) return null;
  return await native.writeBackupFile(name, content);
}

export async function deleteIosBackupFile(uriOrName: string): Promise<boolean> {
  if (Platform.OS !== 'ios' || !native?.deleteBackupFile) return false;
  try {
    return await native.deleteBackupFile(uriOrName);
  } catch {
    return false;
  }
}
