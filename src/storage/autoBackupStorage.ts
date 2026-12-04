import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

/**
 * Automatic backups. The derived key (never the password) is the only
 * sensitive item and lives in secure storage; everything else is status the UI
 * shows and is safe in AsyncStorage.
 */
export const AUTO_BACKUP_KEY = 'local-secret-vault.autoBackupKey';
const STATUS_KEY = 'local-secret-vault.autoBackupStatus';
const STORE_OPTIONS = { keychainService: 'local-secret-vault' };

/** PBKDF2 output + salt, base64. Files encrypted with it open with the password. */
export type AutoBackupKeyRecord = { key: string; salt: string; iterations: number };

export type AutoBackupFileRef = { uri: string; name: string };

export type StoredAutoBackupState = {
  /** Android: SAF tree URI. iOS: the Documents/Backups folder. */
  folderUri: string | null;
  folderLabel: string | null;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  dirty: boolean;
  /** Files this app wrote, so rotation works even where the folder listing hides names. */
  files: AutoBackupFileRef[];
  /**
   * Whether a derived key is stored (non-secret flag), so a cold start knows
   * without decrypting the key. Undefined in status written by older builds:
   * the controller then checks the key once and records the answer.
   */
  hasKey?: boolean;
};

export const emptyStoredAutoBackupState: StoredAutoBackupState = {
  folderUri: null,
  folderLabel: null,
  lastSuccessAt: null,
  lastAttemptAt: null,
  lastError: null,
  dirty: false,
  files: [],
};

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

export function sanitizeStoredAutoBackupState(value: unknown): StoredAutoBackupState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...emptyStoredAutoBackupState };
  }
  const v = value as Record<string, unknown>;
  const files = Array.isArray(v.files)
    ? v.files.filter(
        (f): f is AutoBackupFileRef =>
          !!f &&
          typeof f === 'object' &&
          typeof (f as AutoBackupFileRef).uri === 'string' &&
          typeof (f as AutoBackupFileRef).name === 'string',
      )
    : [];
  return {
    folderUri: str(v.folderUri),
    folderLabel: str(v.folderLabel),
    lastSuccessAt: str(v.lastSuccessAt),
    lastAttemptAt: str(v.lastAttemptAt),
    lastError: str(v.lastError),
    dirty: v.dirty === true,
    files,
    ...(typeof v.hasKey === 'boolean' ? { hasKey: v.hasKey } : {}),
  };
}

export async function loadAutoBackupState(): Promise<StoredAutoBackupState> {
  try {
    const payload = await AsyncStorage.getItem(STATUS_KEY);
    return payload
      ? sanitizeStoredAutoBackupState(JSON.parse(payload) as unknown)
      : { ...emptyStoredAutoBackupState };
  } catch {
    return { ...emptyStoredAutoBackupState };
  }
}

export async function saveAutoBackupState(state: StoredAutoBackupState): Promise<void> {
  try {
    await AsyncStorage.setItem(STATUS_KEY, JSON.stringify(state));
  } catch (error) {
    console.warn('Failed to save backup status', error);
  }
}

/**
 * The stored key, or null when there is none (or it is unusable). Throws when
 * secure storage can't be read right now, so a transient Keystore error is
 * never mistaken for "no backup password set".
 */
export async function loadAutoBackupKeyRecord(): Promise<AutoBackupKeyRecord | null> {
  const payload = await SecureStore.getItemAsync(AUTO_BACKUP_KEY, STORE_OPTIONS);
  if (!payload) return null;
  try {
    const v = JSON.parse(payload) as Partial<AutoBackupKeyRecord>;
    if (
      typeof v.key === 'string' &&
      typeof v.salt === 'string' &&
      typeof v.iterations === 'number'
    ) {
      return { key: v.key, salt: v.salt, iterations: v.iterations };
    }
  } catch {
    // unparsable: same as missing
  }
  return null;
}

/** Throws when the key can't be stored (the caller must not report setup success). */
export async function saveAutoBackupKeyRecord(record: AutoBackupKeyRecord): Promise<void> {
  await SecureStore.setItemAsync(AUTO_BACKUP_KEY, JSON.stringify(record), STORE_OPTIONS);
}

export async function deleteAutoBackupKeyRecord(): Promise<void> {
  await SecureStore.deleteItemAsync(AUTO_BACKUP_KEY, STORE_OPTIONS);
}
