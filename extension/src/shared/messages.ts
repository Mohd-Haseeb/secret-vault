/**
 * Messages from the extension's own pages (popup, manager) to the service worker, which
 * alone holds the key and the decrypted vault. Pages get metadata, and one value at a time
 * when the user copies or fills it.
 */
import type { LoginFields } from './changes';
import type { HealthReport } from './health';
import type { EntrySummary } from './vault';
import type { TotpCode } from './totp';

export type Settings = {
  /** Lock after this many minutes without use. 0: only when the browser closes. */
  autoLockMinutes: number;
  /** Clear the clipboard this many seconds after a copy. 0: never. */
  clipboardClearSeconds: number;
  /** After filling a login whose page has no 2FA field yet, copy its current 2FA code. */
  copyTotpAfterFill: boolean;
  /**
   * Suggestions in sign-in fields. Only takes effect while Chrome has granted the optional
   * site access; the worker registers the content script then.
   */
  inlineSuggestions: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  autoLockMinutes: 15,
  clipboardClearSeconds: 30,
  copyTotpAfterFill: true,
  inlineSuggestions: false,
};
export const AUTO_LOCK_CHOICES = [5, 15, 30, 60, 240, 0] as const;
export const CLIPBOARD_CHOICES = [30, 60, 120, 0] as const;

export type SourceInfo = {
  kind: 'file' | 'folder';
  /** File name, shown in the UI. */
  name: string;
  /** File's lastModified (ms), used to spot a newer file in the backup folder. */
  modified: number | null;
};

/** Non-secret facts about the stored backup copy (chrome.storage.local `vault.meta`). */
export type VaultMeta = {
  source: SourceInfo;
  importedAt: number;
  exportedAt: string;
  appVersion: string;
  entryCount: number;
};

/** Fingerprint / face / PIN unlock (WebAuthn PRF). Ids and salt are not secret. */
export type DeviceUnlockInfo = {
  credentialId: string;
  prfSalt: string;
  createdAt: number;
  /** Set up for another backup key (password changed): needs setting up again. */
  stale: boolean;
};

export type Status = {
  hasVault: boolean;
  unlocked: boolean;
  meta: VaultMeta | null;
  settings: Settings;
  /** Browser edits waiting for the phone. `count` is known only while unlocked. */
  changes: { count: number; stale: boolean };
  device: DeviceUnlockInfo | null;
  /** Chrome has granted the optional site access in-page suggestions need. */
  siteAccess: boolean;
};

/** A pending change as pages see it: what changed, never the values. */
export type ChangeSummary = {
  id: string;
  op: 'create' | 'update';
  entryId: string;
  label: string;
  at: string;
  fields: string[];
  /** The item was deleted on the phone; this change can't be applied. */
  orphaned: boolean;
};

export type HealthItem = { id: string; label: string; sub: string };
export type HealthView = { report: HealthReport; items: Record<string, HealthItem> };

/** Content script (in-page suggestions) -> worker. Answered only for the sender's own frame. */
export type InlineRequest =
  | { type: 'inline-query' }
  | { type: 'inline-fill'; id: string }
  | { type: 'inline-unlock' };

export type InlineLogin = { id: string; label: string; username: string };
export type InlineResponses = {
  'inline-query': { state: 'off' | 'locked' | 'none' } | { state: 'ready'; logins: InlineLogin[] };
  'inline-fill': { filled: boolean; totpCopied: boolean };
  'inline-unlock': { opened: boolean };
};

export type PageSummary = { host: string; secure: boolean };

export type FillCheck = 'mismatch' | 'insecure';

export type FillOutcome = { username: boolean; password: boolean; totp: boolean };
export type CardOutcome = { fields: number };

export type RevealTarget = { what: 'primary' } | { what: 'username' } | { what: 'field'; key: string };

/** A newer backup file to load: read from the backup folder by a page. */
export type CandidateFile = { text: string; source: SourceInfo };

export type Request =
  | { type: 'status' }
  | { type: 'unlock'; password: string; candidate?: CandidateFile }
  | { type: 'lock' }
  | { type: 'list'; tabId?: number }
  | { type: 'reveal'; id: string; target: RevealTarget }
  | { type: 'totp'; id: string }
  | { type: 'fill'; id: string; tabId: number; accepted?: FillCheck[] }
  | { type: 'copied' }
  | { type: 'import'; text: string; password: string; source: SourceInfo }
  | { type: 'refresh'; candidate: CandidateFile }
  | { type: 'settings'; settings: Partial<Settings> }
  | { type: 'forget' }
  | { type: 'health' }
  | { type: 'save-login'; id: string | null; fields: LoginFields }
  | { type: 'changes' }
  | { type: 'discard-changes'; ids?: string[] }
  | { type: 'changes-file' }
  | { type: 'site-access-changed' }
  | { type: 'device-setup'; credentialId: string; prfSalt: string; prf: string }
  | { type: 'device-unlock'; prf: string; candidate?: CandidateFile }
  | { type: 'device-remove' }
  | { type: 'strength'; password: string };

export type Responses = {
  status: Status;
  unlock: { status: Status; candidate: 'loaded' | 'same' | 'wrong-password' | 'invalid' | 'none' };
  lock: Status;
  list: { entries: EntrySummary[]; page: PageSummary | null; matchIds: string[] };
  reveal: { value: string };
  totp: TotpCode;
  fill:
    | { result: 'filled'; outcome: FillOutcome; totpCopied: boolean; clearInSeconds: number }
    | { result: 'card-filled'; outcome: CardOutcome }
    | { result: 'nothing-to-fill' }
    | { result: 'confirm'; check: FillCheck; host: string };
  copied: { clearInSeconds: number };
  import: Status;
  refresh: { result: 'loaded' | 'same' | 'needs-password'; status: Status };
  settings: Status;
  forget: Status;
  health: HealthView;
  'save-login': { id: string; status: Status };
  changes: { changes: ChangeSummary[]; stale: boolean };
  'discard-changes': Status;
  'changes-file': { name: string; text: string | null; count: number };
  'site-access-changed': Status;
  'device-setup': Status;
  'device-unlock': { status: Status; candidate: 'loaded' | 'same' | 'needs-password' | 'none' };
  'device-remove': Status;
  strength: { score: number; label: string; hint?: string };
};

export type Reply<T extends Request['type']> =
  | { ok: true; data: Responses[T] }
  | { ok: false; error: string; code?: string };

/** Thrown by `send` when the worker reports an error; `code` is a BackupErrorCode or similar. */
export class RequestError extends Error {
  constructor(
    message: string,
    public code?: string,
  ) {
    super(message);
    this.name = 'RequestError';
  }
}

export async function send<R extends Request>(request: R): Promise<Responses[R['type']]> {
  const reply = (await chrome.runtime.sendMessage(request)) as Reply<R['type']> | undefined;
  if (!reply) throw new RequestError('Secret Vault did not respond. Try again.');
  if (!reply.ok) throw new RequestError(reply.error, reply.code);
  return reply.data;
}

/**
 * Offscreen document <-> worker. The document asks for its job when it loads (so there is
 * no message for it to miss), does it, and reports back; the worker then closes it.
 */
export type ClipboardJob = { action: 'copy'; text: string } | { action: 'clear' };
export type OffscreenMessage =
  | { target: 'worker'; type: 'clipboard-job' }
  | { target: 'worker'; type: 'clipboard-done'; ok: boolean };
