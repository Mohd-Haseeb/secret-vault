import AsyncStorage from '@react-native-async-storage/async-storage';
import { VaultSettings } from '../types';

const SETTINGS_KEY = 'local-secret-vault.settings';

export const defaultVaultSettings: VaultSettings = {
  lockTimeout: 'immediate',
  clipboardTimeout: '45s',
  requireAuthOnReveal: true,
  blockScreenshots: true,
  autofillEnabled: false,
  autofillCopyTotp: true,
  autofillOfferSave: true,
  autoBackupEnabled: false,
  autofillCards: false,
  expiryReminders: false,
};

/**
 * Onboarding turns automatic backups on for new installs (after the folder and
 * password are set up). Existing users keep the default (false) until they set
 * it up in Backup & restore.
 */
export const AUTO_BACKUP_ENABLED_FOR_NEW_USERS = true;

const LOCK_TIMEOUTS: readonly VaultSettings['lockTimeout'][] = ['immediate', '15s', '30s', '60s'];
const CLIPBOARD_TIMEOUTS: readonly VaultSettings['clipboardTimeout'][] = ['15s', '45s', '90s'];
const BOOLEAN_KEYS = [
  'requireAuthOnReveal',
  'blockScreenshots',
  'autofillEnabled',
  'autofillCopyTotp',
  'autofillOfferSave',
  'autoBackupEnabled',
  'autofillCards',
  'expiryReminders',
] as const;

/**
 * Keeps every valid field and falls back to the default for each invalid or
 * missing one, so one unknown value (e.g. written by a newer build before a
 * downgrade) doesn't silently reset every security setting.
 */
export function sanitizeVaultSettings(value: unknown): VaultSettings {
  const result: VaultSettings = { ...defaultVaultSettings };
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return result;
  }
  const candidate = value as Record<string, unknown>;
  if (LOCK_TIMEOUTS.includes(candidate.lockTimeout as VaultSettings['lockTimeout'])) {
    result.lockTimeout = candidate.lockTimeout as VaultSettings['lockTimeout'];
  }
  if (
    CLIPBOARD_TIMEOUTS.includes(candidate.clipboardTimeout as VaultSettings['clipboardTimeout'])
  ) {
    result.clipboardTimeout = candidate.clipboardTimeout as VaultSettings['clipboardTimeout'];
  }
  for (const key of BOOLEAN_KEYS) {
    if (typeof candidate[key] === 'boolean') {
      result[key] = candidate[key] as boolean;
    }
  }
  return result;
}

export async function loadVaultSettings(): Promise<VaultSettings> {
  try {
    const payload = await AsyncStorage.getItem(SETTINGS_KEY);
    if (!payload) {
      return defaultVaultSettings;
    }
    return sanitizeVaultSettings(JSON.parse(payload) as unknown);
  } catch (error) {
    console.warn('Failed to load vault settings', error);
    return defaultVaultSettings;
  }
}

/**
 * Throws when the settings can't be persisted: callers roll back, so a
 * security setting never looks changed while the old value is still stored.
 */
export async function saveVaultSettings(settings: VaultSettings): Promise<void> {
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}
