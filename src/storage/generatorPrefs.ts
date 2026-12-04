import AsyncStorage from '@react-native-async-storage/async-storage';
import { PasswordOptions } from '../types';
import {
  clampWordCount,
  defaultPassphraseOptions,
  PassphraseOptions,
  PassphraseSeparator,
  SEPARATOR_CHARS,
} from '../vault/passphrase';
import { defaultPasswordOptions } from '../vault/vaultHelpers';

/**
 * The password generator's last-used options (length and character classes),
 * shared by the generator screen and the editor's generator sheet. Only the
 * options are stored, never a generated password.
 */
const STORAGE_KEY = 'local-secret-vault.generatorOptions';

export const PASSWORD_LENGTH_MIN = 8;
export const PASSWORD_LENGTH_MAX = 128;

const CLASS_KEYS = ['uppercase', 'lowercase', 'numbers', 'symbols'] as const;

/** Valid options from anything (stored JSON, older versions); falls back to the defaults per field. */
export function sanitizeGeneratorOptions(raw: unknown): PasswordOptions {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const length =
    typeof input.length === 'number' && Number.isFinite(input.length)
      ? Math.min(PASSWORD_LENGTH_MAX, Math.max(PASSWORD_LENGTH_MIN, Math.round(input.length)))
      : defaultPasswordOptions.length;
  const options: PasswordOptions = { ...defaultPasswordOptions, length };
  for (const key of CLASS_KEYS) {
    if (typeof input[key] === 'boolean') options[key] = input[key] as boolean;
  }
  // At least one character class must stay on.
  if (!CLASS_KEYS.some((key) => options[key])) {
    for (const key of CLASS_KEYS) options[key] = defaultPasswordOptions[key];
  }
  return options;
}

export function sameGeneratorOptions(a: PasswordOptions, b: PasswordOptions): boolean {
  return a.length === b.length && CLASS_KEYS.every((key) => a[key] === b[key]);
}

let cached: PasswordOptions | null = null;

/** Last loaded or saved options, without waiting for storage (defaults before the first load). */
export function getCachedGeneratorOptions(): PasswordOptions {
  return cached ?? defaultPasswordOptions;
}

export async function loadGeneratorOptions(): Promise<PasswordOptions> {
  if (cached) return cached;
  try {
    const payload = await AsyncStorage.getItem(STORAGE_KEY);
    cached = sanitizeGeneratorOptions(payload ? JSON.parse(payload) : null);
  } catch {
    cached = defaultPasswordOptions;
  }
  return cached;
}

export async function saveGeneratorOptions(options: PasswordOptions): Promise<void> {
  cached = sanitizeGeneratorOptions(options);
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(cached));
  } catch {
    // Forgetting the generator settings is harmless.
  }
}

/** Tests only. */
export function resetGeneratorOptionsCacheForTests() {
  cached = null;
  cachedPassphrase = null;
}

// ---- Passphrase mode (separate keys, so the stored password options stay as they were) ----

const MODE_KEY = 'local-secret-vault.generatorMode';
const PASSPHRASE_KEY = 'local-secret-vault.passphraseOptions';

export type GeneratorMode = 'password' | 'passphrase';

const SEPARATORS = Object.keys(SEPARATOR_CHARS) as PassphraseSeparator[];

export function sanitizePassphraseOptions(raw: unknown): PassphraseOptions {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const d = defaultPassphraseOptions;
  return {
    words: typeof input.words === 'number' ? clampWordCount(input.words) : d.words,
    separator: SEPARATORS.includes(input.separator as PassphraseSeparator)
      ? (input.separator as PassphraseSeparator)
      : d.separator,
    capitalize: typeof input.capitalize === 'boolean' ? input.capitalize : d.capitalize,
    addNumber: typeof input.addNumber === 'boolean' ? input.addNumber : d.addNumber,
  };
}

export type PassphrasePrefs = { mode: GeneratorMode; passphrase: PassphraseOptions };

let cachedPassphrase: PassphrasePrefs | null = null;

export function getCachedPassphrasePrefs(): PassphrasePrefs {
  return cachedPassphrase ?? { mode: 'password', passphrase: defaultPassphraseOptions };
}

export async function loadPassphrasePrefs(): Promise<PassphrasePrefs> {
  if (cachedPassphrase) return cachedPassphrase;
  try {
    const [mode, payload] = await Promise.all([
      AsyncStorage.getItem(MODE_KEY),
      AsyncStorage.getItem(PASSPHRASE_KEY),
    ]);
    cachedPassphrase = {
      mode: mode === 'passphrase' ? 'passphrase' : 'password',
      passphrase: sanitizePassphraseOptions(payload ? JSON.parse(payload) : null),
    };
  } catch {
    cachedPassphrase = { mode: 'password', passphrase: defaultPassphraseOptions };
  }
  return cachedPassphrase;
}

export async function savePassphrasePrefs(prefs: PassphrasePrefs): Promise<void> {
  cachedPassphrase = {
    mode: prefs.mode === 'passphrase' ? 'passphrase' : 'password',
    passphrase: sanitizePassphraseOptions(prefs.passphrase),
  };
  try {
    await Promise.all([
      AsyncStorage.setItem(MODE_KEY, cachedPassphrase.mode),
      AsyncStorage.setItem(PASSPHRASE_KEY, JSON.stringify(cachedPassphrase.passphrase)),
    ]);
  } catch {
    // Forgetting the generator settings is harmless.
  }
}
