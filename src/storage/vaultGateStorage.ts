import * as SecureStore from 'expo-secure-store';
import { parseGateRecord, type VaultGateRecord } from '../vault/vaultGateLogic';

/** Where the vault password's verifier lives (docs/VAULT_PASSWORD.md). Never the password. */
const GATE_KEY = 'local-secret-vault.gate';
const FAILURES_KEY = 'local-secret-vault.gate.failures';
const BIO_KEY = 'local-secret-vault.gate.bio';

const OPTIONS = { keychainService: 'local-secret-vault' };
/** Its own service: on Android each service has its own Keystore key, and this one needs biometrics. */
const BIO_SERVICE = 'local-secret-vault.gate.bio';

/**
 * The stored record, or null when no vault password is set. Throws when it can't be read or is
 * damaged: callers must then keep the vault locked, never treat it as "no password".
 */
export async function loadGateRecord(): Promise<VaultGateRecord | null> {
  const raw = await SecureStore.getItemAsync(GATE_KEY, OPTIONS);
  if (raw === null || raw === undefined) return null;
  const record = parseGateRecord(raw);
  if (!record) throw new Error('The vault password record is damaged');
  return record;
}

/** Writes the record and reads it back: a password that wasn't stored must never look set. */
export async function saveGateRecord(record: VaultGateRecord): Promise<void> {
  const text = JSON.stringify(record);
  await SecureStore.setItemAsync(GATE_KEY, text, OPTIONS);
  if ((await SecureStore.getItemAsync(GATE_KEY, OPTIONS)) !== text) {
    throw new Error('The vault password was not stored');
  }
}

export async function deleteGateRecord(): Promise<void> {
  await SecureStore.deleteItemAsync(GATE_KEY, OPTIONS);
  await SecureStore.deleteItemAsync(FAILURES_KEY, OPTIONS).catch(() => undefined);
}

/** Wrong tries in a row. Unreadable or nonsense counts as many: it must not reset the wait. */
export async function loadGateFailures(): Promise<number> {
  const raw = await SecureStore.getItemAsync(FAILURES_KEY, OPTIONS);
  if (raw === null || raw === undefined) return 0;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : 5;
}

export async function saveGateFailures(failures: number): Promise<void> {
  if (failures === 0) await SecureStore.deleteItemAsync(FAILURES_KEY, OPTIONS);
  else await SecureStore.setItemAsync(FAILURES_KEY, String(failures), OPTIONS);
}

export function canUseStrongBiometrics(): boolean {
  try {
    return SecureStore.canUseBiometricAuthentication() === true;
  } catch {
    return false;
  }
}

function bioOptions(prompt: string) {
  return {
    keychainService: BIO_SERVICE,
    requireAuthentication: true,
    authenticationPrompt: prompt,
  };
}

/** Android asks for a fingerprint or face to write it; iOS doesn't. Throws on cancel. */
export async function saveBiometricToken(token: string, prompt: string): Promise<void> {
  // iOS updates an existing item in place, which fails for good once a changed fingerprint or
  // face has invalidated it. Whatever is there is being replaced anyway.
  await deleteBiometricToken().catch(() => undefined);
  await SecureStore.setItemAsync(BIO_KEY, token, bioOptions(prompt));
}

/**
 * Asks for a fingerprint or face and resolves the token. Null when the enrolled biometrics
 * changed since it was written (the OS dropped the key). Throws on cancel or lockout.
 */
export async function readBiometricToken(prompt: string): Promise<string | null> {
  return (await SecureStore.getItemAsync(BIO_KEY, bioOptions(prompt))) ?? null;
}

export async function deleteBiometricToken(): Promise<void> {
  await SecureStore.deleteItemAsync(BIO_KEY, { keychainService: BIO_SERVICE });
}
