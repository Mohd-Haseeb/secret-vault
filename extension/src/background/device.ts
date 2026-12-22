/**
 * Unlock with this computer's fingerprint, face, PIN or security key (WebAuthn PRF).
 *
 * At setup a page creates a credential and evaluates its PRF with a random salt; the 32-byte
 * output never leaves the authenticator except to the extension, and is turned (HKDF) into an
 * AES-256-GCM key that wraps the vault key. Only the wrapped key, the credential id and the
 * salt are stored (chrome.storage.local). Unlocking evaluates the PRF again (user
 * verification required), unwraps the key and opens the stored backup with it.
 *
 * Trade-off, stated in the UI: whoever can pass this computer's check (or holds the security
 * key) can open the vault in this browser profile without the backup password.
 */
import { base64ToBytes, bytesToBase64 } from '../shared/base64';
import type { DeviceUnlockInfo } from '../shared/messages';

const KEY = 'unlock.device';
const INFO = new TextEncoder().encode('secret-vault-extension:device-unlock:v1');

type Stored = {
  credentialId: string;
  prfSalt: string;
  iv: string;
  wrapped: string;
  kdfId: string;
  createdAt: number;
};

async function wrappingKey(prf: Uint8Array<ArrayBuffer>, usage: KeyUsage): Promise<CryptoKey> {
  if (prf.length < 32) throw new Error('The authenticator returned too little key material.');
  const base = await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: INFO },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

async function read(): Promise<Stored | null> {
  const got = await chrome.storage.local.get(KEY);
  const s = got[KEY] as Stored | undefined;
  return s && typeof s.wrapped === 'string' && typeof s.credentialId === 'string' ? s : null;
}

export async function deviceInfo(kdfId: string | null): Promise<DeviceUnlockInfo | null> {
  const s = await read();
  if (!s) return null;
  return {
    credentialId: s.credentialId,
    prfSalt: s.prfSalt,
    createdAt: s.createdAt,
    stale: kdfId !== null && s.kdfId !== kdfId,
  };
}

export async function storedDeviceKdfId(): Promise<string | null> {
  return (await read())?.kdfId ?? null;
}

export async function setupDevice(
  input: { credentialId: string; prfSalt: string; prf: string },
  vaultKey: Uint8Array<ArrayBuffer>,
  kdfId: string,
): Promise<void> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const prf = base64ToBytes(input.prf);
  try {
    const wrapped = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(kdfId) },
      await wrappingKey(prf, 'encrypt'),
      vaultKey,
    );
    const stored: Stored = {
      credentialId: input.credentialId,
      prfSalt: input.prfSalt,
      iv: bytesToBase64(iv),
      wrapped: bytesToBase64(new Uint8Array(wrapped)),
      kdfId,
      createdAt: Date.now(),
    };
    await chrome.storage.local.set({ [KEY]: stored });
  } finally {
    prf.fill(0);
  }
}

/** The vault key, or null when the PRF output doesn't unwrap it. */
export async function unwrapDeviceKey(prfB64: string): Promise<{ key: Uint8Array<ArrayBuffer>; kdfId: string } | null> {
  const s = await read();
  if (!s) return null;
  let prf: Uint8Array<ArrayBuffer>;
  try {
    prf = base64ToBytes(prfB64);
  } catch {
    return null;
  }
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(s.iv), additionalData: new TextEncoder().encode(s.kdfId) },
      await wrappingKey(prf, 'decrypt'),
      base64ToBytes(s.wrapped),
    );
    return { key: new Uint8Array(plain), kdfId: s.kdfId };
  } catch {
    return null;
  } finally {
    prf.fill(0);
  }
}

export async function removeDevice(): Promise<void> {
  await chrome.storage.local.remove(KEY);
}
