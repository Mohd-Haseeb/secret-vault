/**
 * Persistent storage (chrome.storage.local, on disk): only the backup file as the app wrote it
 * (still encrypted, minus its attached files), non-secret facts about it, and settings.
 * Nothing decrypted is ever written here.
 */
import { withoutAttachments } from '../shared/backup';
import {
  AUTO_LOCK_CHOICES,
  CLIPBOARD_CHOICES,
  DEFAULT_SETTINGS,
  type Settings,
  type VaultMeta,
} from '../shared/messages';

const KEYS = { backup: 'vault.backup', meta: 'vault.meta', settings: 'settings' } as const;

export type StoredVault = { text: string; meta: VaultMeta };

export async function readVault(): Promise<StoredVault | null> {
  const got = await chrome.storage.local.get([KEYS.backup, KEYS.meta]);
  const text = got[KEYS.backup];
  const meta = got[KEYS.meta] as VaultMeta | undefined;
  if (typeof text !== 'string' || !meta) return null;
  return { text, meta };
}

export async function writeVault(vault: StoredVault): Promise<void> {
  await chrome.storage.local.set({
    [KEYS.backup]: withoutAttachments(vault.text),
    [KEYS.meta]: vault.meta,
  });
}

export async function clearVault(): Promise<void> {
  await chrome.storage.local.remove([KEYS.backup, KEYS.meta]);
}

export async function readSettings(): Promise<Settings> {
  const got = await chrome.storage.local.get(KEYS.settings);
  return sanitizeSettings(got[KEYS.settings]);
}

export async function writeSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [KEYS.settings]: settings });
}

export function sanitizeSettings(raw: unknown): Settings {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Partial<Settings>;
  const pick = <T extends number>(value: unknown, choices: readonly T[], fallback: T): T =>
    choices.includes(value as T) ? (value as T) : fallback;
  return {
    autoLockMinutes: pick(s.autoLockMinutes, AUTO_LOCK_CHOICES, DEFAULT_SETTINGS.autoLockMinutes as 15),
    clipboardClearSeconds: pick(
      s.clipboardClearSeconds,
      CLIPBOARD_CHOICES,
      DEFAULT_SETTINGS.clipboardClearSeconds as 30,
    ),
    copyTotpAfterFill:
      typeof s.copyTotpAfterFill === 'boolean' ? s.copyTotpAfterFill : DEFAULT_SETTINGS.copyTotpAfterFill,
    inlineSuggestions:
      typeof s.inlineSuggestions === 'boolean' ? s.inlineSuggestions : DEFAULT_SETTINGS.inlineSuggestions,
  };
}
