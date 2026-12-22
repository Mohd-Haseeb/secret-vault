/**
 * Unlocked state. The derived key lives in chrome.storage.session: memory only, never
 * written to disk, cleared when the browser closes, and readable only by the extension's own
 * pages and worker (not content scripts). The decrypted vault is kept only in this worker's
 * memory and rebuilt from the stored file when the worker restarts.
 *
 * Locks when: the user locks, the auto-lock deadline passes (checked by timestamp on every
 * use, with an alarm as backstop), the computer's screen locks, or the browser closes.
 */
import { base64ToBytes, bytesToBase64 } from '../shared/base64';
import { decryptWithKey, parseBackupFile } from '../shared/backup';
import { parsePayload, type VaultPayload } from '../shared/vault';
import { readSettings, readVault } from './store';

const SESSION_KEY = 'session';
export const LOCK_ALARM = 'auto-lock';
/** Don't rewrite the deadline more often than this (popup 2FA codes poll every second). */
const EXTEND_STEP_MS = 15_000;

type SessionState = { key: string; kdfId: string; lockAt: number | null };

let cache: { importedAt: number; payload: VaultPayload } | null = null;

async function readSession(): Promise<SessionState | null> {
  const got = await chrome.storage.session.get(SESSION_KEY);
  const s = got[SESSION_KEY] as SessionState | undefined;
  return s && typeof s.key === 'string' ? s : null;
}

async function lockDeadline(now: number): Promise<number | null> {
  const { autoLockMinutes } = await readSettings();
  return autoLockMinutes > 0 ? now + autoLockMinutes * 60_000 : null;
}

async function scheduleLock(lockAt: number | null): Promise<void> {
  if (lockAt === null) await chrome.alarms.clear(LOCK_ALARM);
  else await chrome.alarms.create(LOCK_ALARM, { when: lockAt });
}

/** Starts a session with `key` and caches `payload` (already decrypted by the caller). */
export async function startSession(
  key: Uint8Array,
  kdfId: string,
  payload: VaultPayload,
  importedAt: number,
): Promise<void> {
  const lockAt = await lockDeadline(Date.now());
  await chrome.storage.session.set({
    [SESSION_KEY]: { key: bytesToBase64(key), kdfId, lockAt } satisfies SessionState,
  });
  cache = { importedAt, payload };
  await scheduleLock(lockAt);
}

/** Called on every lock, so other modules drop what they keep decrypted in memory. */
const lockHooks: (() => void)[] = [];
export function onLock(hook: () => void): void {
  lockHooks.push(hook);
}

export async function lock(): Promise<void> {
  cache = null;
  for (const hook of lockHooks) hook();
  await chrome.storage.session.remove(SESSION_KEY);
  await chrome.alarms.clear(LOCK_ALARM);
}

/** True while a session exists and its deadline hasn't passed (doesn't extend it). */
export async function isUnlocked(): Promise<boolean> {
  const s = await readSession();
  if (!s) return false;
  if (s.lockAt !== null && Date.now() >= s.lockAt) {
    await lock();
    return false;
  }
  return true;
}

export type Unlocked = { payload: VaultPayload; key: Uint8Array<ArrayBuffer>; kdfId: string };

/**
 * The open vault, or null when locked. Counts as use: pushes the auto-lock deadline back.
 */
export async function useVault(): Promise<Unlocked | null> {
  const s = await readSession();
  if (!s) return null;
  const now = Date.now();
  if (s.lockAt !== null && now >= s.lockAt) {
    await lock();
    return null;
  }
  const next = await lockDeadline(now);
  if (next === null || s.lockAt === null || next - s.lockAt >= EXTEND_STEP_MS) {
    await chrome.storage.session.set({ [SESSION_KEY]: { ...s, lockAt: next } });
    await scheduleLock(next);
  }
  const key = base64ToBytes(s.key);
  const stored = await readVault();
  if (!stored) {
    await lock();
    return null;
  }
  if (!cache || cache.importedAt !== stored.meta.importedAt) {
    // The worker was restarted (memory lost) or the file was replaced: decrypt again.
    const file = parseBackupFile(stored.text);
    const payload = parsePayload(await decryptWithKey(file, key));
    if (!payload) {
      await lock();
      return null;
    }
    cache = { importedAt: stored.meta.importedAt, payload };
  }
  return { payload: cache.payload, key, kdfId: s.kdfId };
}

/** Re-applies the auto-lock setting to an open session. */
export async function applyAutoLock(): Promise<void> {
  const s = await readSession();
  if (!s) return;
  const lockAt = await lockDeadline(Date.now());
  await chrome.storage.session.set({ [SESSION_KEY]: { ...s, lockAt } });
  await scheduleLock(lockAt);
}
