/**
 * The log of browser edits waiting for the phone (see src/shared/changes.ts). It holds
 * passwords, so on disk it is encrypted with the vault key (AES-256-GCM, its own AAD), like
 * the backup itself; the decrypted log lives only in this worker's memory.
 *
 * The log is tied to the key it was encrypted with (`kdfId`). If a backup with another
 * password is loaded while locked, the old key is gone and the log can't be read: it is kept
 * ("stale") until the user unlocks with the old password again or discards it.
 */
import { base64ToBytes, bytesToBase64 } from '../shared/base64';
import { browserName } from '../shared/browser';
import { MAX_PENDING_CHANGES, withoutHandled, type Change } from '../shared/changes';

const LOG_KEY = 'changes.log';
const DEVICE_KEY = 'device';
const AAD = new TextEncoder().encode('secret-vault-extension:changes-log:v1');

type StoredLog = { kdfId: string; iv: string; data: string };

export type LogState = { changes: Change[]; stale: boolean };

let memory: { kdfId: string; changes: Change[] } | null = null;

async function aesKey(key: Uint8Array<ArrayBuffer>, usage: KeyUsage) {
  return crypto.subtle.importKey('raw', key, 'AES-GCM', false, [usage]);
}

async function readStored(): Promise<StoredLog | null> {
  const got = await chrome.storage.local.get(LOG_KEY);
  const s = got[LOG_KEY] as StoredLog | undefined;
  return s && typeof s.data === 'string' && typeof s.iv === 'string' && typeof s.kdfId === 'string' ? s : null;
}

/** The pending changes for the open vault. */
export async function readLog(key: Uint8Array<ArrayBuffer>, kdfId: string): Promise<LogState> {
  if (memory && memory.kdfId === kdfId) return { changes: memory.changes, stale: false };
  const stored = await readStored();
  if (!stored) {
    memory = { kdfId, changes: [] };
    return { changes: [], stale: false };
  }
  if (stored.kdfId !== kdfId) return { changes: [], stale: true };
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(stored.iv), additionalData: AAD },
      await aesKey(key, 'decrypt'),
      base64ToBytes(stored.data),
    );
    const changes = JSON.parse(new TextDecoder().decode(plain)) as Change[];
    memory = { kdfId, changes: Array.isArray(changes) ? changes : [] };
    return { changes: memory.changes, stale: false };
  } catch {
    // Same kdfId but undecryptable: damaged. Treat like a stale log (kept, not shown).
    return { changes: [], stale: true };
  }
}

export async function writeLog(changes: Change[], key: Uint8Array<ArrayBuffer>, kdfId: string): Promise<void> {
  if (changes.length > MAX_PENDING_CHANGES) {
    throw new Error('Too many changes are waiting for your phone. Apply them there first.');
  }
  if (changes.length === 0) {
    await chrome.storage.local.remove(LOG_KEY);
    memory = { kdfId, changes: [] };
    return;
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: AAD },
    await aesKey(key, 'encrypt'),
    new TextEncoder().encode(JSON.stringify(changes)),
  );
  const stored: StoredLog = { kdfId, iv: bytesToBase64(iv), data: bytesToBase64(new Uint8Array(data)) };
  await chrome.storage.local.set({ [LOG_KEY]: stored });
  memory = { kdfId, changes };
}

/**
 * After a new backup is loaded: drops what the phone has handled and, if the key changed
 * while unlocked (`previous` known), re-encrypts the log with the new key.
 */
export async function carryLog(
  previous: { key: Uint8Array<ArrayBuffer>; kdfId: string } | null,
  next: { key: Uint8Array<ArrayBuffer>; kdfId: string },
  handled: string[],
): Promise<void> {
  const stored = await readStored();
  if (!stored) return;
  let state: LogState;
  if (stored.kdfId === next.kdfId) state = await readLog(next.key, next.kdfId);
  else if (previous && stored.kdfId === previous.kdfId) state = await readLog(previous.key, previous.kdfId);
  else return; // can't read it: stays stale
  if (state.stale) return;
  await writeLog(withoutHandled(state.changes, handled), next.key, next.kdfId);
}

/** Drops the pending changes from memory (lock). The encrypted copy stays. */
export function forgetLogMemory(): void {
  memory = null;
}

export async function clearLog(): Promise<void> {
  memory = null;
  await chrome.storage.local.remove(LOG_KEY);
}

export async function hasStaleLog(kdfId: string | null): Promise<boolean> {
  const stored = await readStored();
  return !!stored && stored.kdfId !== kdfId;
}

export type Device = { id: string; name: string };

/** A random id for this browser profile (non-secret), so the phone can tell sources apart. */
export async function device(): Promise<Device> {
  const got = await chrome.storage.local.get(DEVICE_KEY);
  const d = got[DEVICE_KEY] as Device | undefined;
  if (d && typeof d.id === 'string' && typeof d.name === 'string') return d;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform;
  const next: Device = {
    id: crypto.randomUUID().replace(/-/g, '').slice(0, 12),
    name: platform ? `${browserName()} on ${platform}` : browserName(),
  };
  await chrome.storage.local.set({ [DEVICE_KEY]: next });
  return next;
}
