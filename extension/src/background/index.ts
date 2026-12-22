/**
 * Service worker (Firefox: background page): the only place the key and the decrypted vault exist. Answers requests from
 * the extension's own pages (popup, manager, unlock window); content scripts (in-page
 * suggestions, only when the user turned them on) get a small, separate set of requests
 * answered for their own frame only. No network: the CSP sets connect-src 'none'.
 */
import { encryptChangesFile, kdfId as kdfIdOf, parseBackupFile } from '../shared/backup';
import {
  CHANGES_FORMAT,
  CHANGES_VERSION,
  MAX_PENDING_CHANGES,
  applyChanges,
  newChangeId,
  newEntryId,
  orphanedChanges,
  recordEdit,
  validateLogin,
  type Change,
  type ChangesPayload,
} from '../shared/changes';
import { clearFolder } from '../shared/folder';
import { computeHealth } from '../shared/health';
import type {
  CandidateFile,
  ChangeSummary,
  FillCheck,
  HealthItem,
  InlineRequest,
  InlineResponses,
  OffscreenMessage,
  Reply,
  Request,
  Responses,
  Status,
  VaultMeta,
} from '../shared/messages';
import { describeOpenError, openWithKey, openWithPassword, type Opened } from '../shared/open';
import { pageInfo } from '../shared/sites';
import { estimatePasswordStrength } from '../shared/strength';
import { generateTotp, parseTotp } from '../shared/totp';
import { byPinnedThenLabel, matchingLogins, summarize, type VaultEntry, type VaultPayload } from '../shared/vault';
import { CLIPBOARD_ALARM, clearClipboard, onClipboardDone, scheduleClipboardClear, takeClipboardJob } from './clipboard';
import { deviceInfo, removeDevice, setupDevice, unwrapDeviceKey } from './device';
import { Failure, LOCKED } from './failure';
import { fillCardInto, fillLogin, quickFill, tabPage } from './fill';
import { hasSiteAccess, syncInlineScript } from './inline';
import { carryLog, clearLog, device, forgetLogMemory, hasStaleLog, readLog, writeLog } from './pending';
import { LOCK_ALARM, applyAutoLock, isUnlocked, lock, onLock, startSession, useVault } from './session';
import { clearVault, readSettings, readVault, sanitizeSettings, writeSettings, writeVault } from './store';

onLock(forgetLogMemory);

/** The open vault as the browser shows it: backup + pending browser edits. */
type OpenVault = {
  payload: VaultPayload;
  entries: VaultEntry[];
  changes: Change[];
  stale: boolean;
  key: Uint8Array<ArrayBuffer>;
  kdfId: string;
};

async function openVault(): Promise<OpenVault | null> {
  const open = await useVault();
  if (!open) return null;
  const log = await readLog(open.key, open.kdfId);
  return {
    payload: open.payload,
    entries: log.changes.length ? applyChanges(open.payload.entries, log.changes) : open.payload.entries,
    changes: log.changes,
    stale: log.stale,
    key: open.key,
    kdfId: open.kdfId,
  };
}

async function requireVault(): Promise<OpenVault> {
  const open = await openVault();
  if (!open) throw LOCKED;
  return open;
}

function storedKdfId(text: string): string | null {
  try {
    return kdfIdOf(parseBackupFile(text));
  } catch {
    return null;
  }
}

async function status(): Promise<Status> {
  const [vault, settings, unlocked, siteAccess] = await Promise.all([
    readVault(),
    readSettings(),
    isUnlocked(),
    hasSiteAccess(),
  ]);
  const open = vault && unlocked ? await openVault().catch(() => null) : null;
  const kdfId = open?.kdfId ?? (vault ? storedKdfId(vault.text) : null);
  const changes = open
    ? { count: open.changes.length, stale: open.stale }
    : { count: 0, stale: await hasStaleLog(kdfId) };
  return {
    hasVault: !!vault,
    unlocked: !!vault && unlocked,
    meta: vault?.meta ?? null,
    settings,
    changes,
    device: await deviceInfo(kdfId),
    siteAccess,
  };
}

/** Stores a newly opened backup, carries the change log over and starts the session. */
async function store(
  opened: Opened,
  text: string,
  source: VaultMeta['source'],
  previous: { key: Uint8Array<ArrayBuffer>; kdfId: string } | null,
): Promise<void> {
  const meta: VaultMeta = {
    source,
    importedAt: Date.now(),
    exportedAt: opened.payload.exportedAt,
    appVersion: opened.payload.appVersion,
    entryCount: opened.payload.entries.length,
  };
  await writeVault({ text, meta });
  await startSession(opened.key, opened.kdfId, opened.payload, meta.importedAt);
  await carryLog(previous, { key: opened.key, kdfId: opened.kdfId }, opened.payload.handledChanges);
}

function sameSource(a: VaultMeta['source'] | undefined, b: VaultMeta['source']): boolean {
  return !!a && a.kind === b.kind && a.name === b.name && a.modified === b.modified;
}

function findEntry(entries: VaultEntry[], id: string): VaultEntry {
  const entry = entries.find((e) => e.id === id);
  if (!entry) throw new Failure('That item is no longer in the vault.');
  return entry;
}

async function fill(id: string, tabId: number, accepted: FillCheck[] = []): Promise<Responses['fill']> {
  const open = await requireVault();
  const entry = findEntry(open.entries, id);
  const page = await tabPage(tabId);
  if (!page) throw new Failure("Secret Vault can't fill this page.");
  if (entry.kind === 'card') return fillCardInto(entry, page, { tabId }, accepted);
  if (entry.kind !== 'login') throw new Failure('Only logins and payment cards can be filled.');
  return fillLogin(entry, page, { tabId }, accepted);
}

async function unlock(password: string, candidate?: CandidateFile): Promise<Responses['unlock']> {
  const stored = await readVault();
  if (!stored) throw new Failure('Load a backup file first.', 'no-vault');
  let candidateResult: Responses['unlock']['candidate'] = 'none';
  if (candidate) {
    if (sameSource(stored.meta.source, candidate.source)) {
      candidateResult = 'same';
    } else {
      try {
        const opened = await openWithPassword(candidate.text, password);
        await store(opened, candidate.text, candidate.source, null);
        return { status: await status(), candidate: 'loaded' };
      } catch (error) {
        candidateResult = describeOpenError(error).code === 'wrong-password' ? 'wrong-password' : 'invalid';
      }
    }
  }
  try {
    const opened = await openWithPassword(stored.text, password);
    await startSession(opened.key, opened.kdfId, opened.payload, stored.meta.importedAt);
  } catch (error) {
    const { message, code } = describeOpenError(error);
    throw new Failure(code === 'wrong-password' ? 'Wrong backup password.' : message, code);
  }
  return { status: await status(), candidate: candidateResult };
}

/** Opens a newer backup with the key in memory (automatic backups share one salt). */
async function refreshWith(
  key: Uint8Array<ArrayBuffer>,
  kdfId: string,
  candidate: CandidateFile,
): Promise<'loaded' | 'same' | 'needs-password'> {
  const stored = await readVault();
  if (sameSource(stored?.meta.source, candidate.source)) return 'same';
  let opened: Opened | null;
  try {
    opened = await openWithKey(candidate.text, key, kdfId);
  } catch (error) {
    const { message, code } = describeOpenError(error);
    // Same salt but the key doesn't open it: treat as a different password.
    if (code === 'wrong-password') return 'needs-password';
    throw new Failure(message, code);
  }
  if (!opened) return 'needs-password';
  await store(opened, candidate.text, candidate.source, { key, kdfId });
  return 'loaded';
}

async function refresh(candidate: CandidateFile): Promise<Responses['refresh']> {
  const open = await requireVault();
  const result = await refreshWith(open.key, open.kdfId, candidate);
  return { result, status: await status() };
}

async function deviceUnlock(prf: string, candidate?: CandidateFile): Promise<Responses['device-unlock']> {
  const stored = await readVault();
  if (!stored) throw new Failure('Load a backup file first.', 'no-vault');
  const unwrapped = await unwrapDeviceKey(prf);
  if (!unwrapped) throw new Failure("That didn't unlock Secret Vault. Use your backup password.", 'device-failed');
  let opened: Opened | null = null;
  try {
    opened = await openWithKey(stored.text, unwrapped.key, unwrapped.kdfId);
  } catch {
    opened = null;
  }
  if (!opened) {
    throw new Failure(
      'Your backup password has changed since you set this up. Unlock with the password, then set it up again.',
      'device-stale',
    );
  }
  await startSession(opened.key, opened.kdfId, opened.payload, stored.meta.importedAt);
  let result: Responses['device-unlock']['candidate'] = 'none';
  if (candidate) result = await refreshWith(opened.key, opened.kdfId, candidate).catch(() => 'none' as const);
  return { status: await status(), candidate: result };
}

const FIELD_NAMES: Record<string, string> = {
  label: 'name',
  username: 'username',
  password: 'password',
  websites: 'websites',
  notes: 'notes',
};

function summarizeChange(entries: VaultEntry[], orphans: Set<string>, change: Change): ChangeSummary {
  const label =
    change.op === 'create'
      ? change.fields.label
      : (change.set.label ?? entries.find((e) => e.id === change.entryId)?.label ?? 'Deleted item');
  const fields = change.op === 'create' ? ['new login'] : Object.keys(change.set).map((k) => FIELD_NAMES[k] ?? k);
  return { id: change.id, op: change.op, entryId: change.entryId, label, at: change.at, fields, orphaned: orphans.has(change.id) };
}

async function changesFile(): Promise<Responses['changes-file']> {
  const open = await requireVault();
  const me = await device();
  const name = `SecretVault-changes-${me.id}.svchanges`;
  if (open.changes.length === 0) return { name, text: null, count: 0 };
  const stored = await readVault();
  if (!stored) throw LOCKED;
  const payload: ChangesPayload = {
    format: CHANGES_FORMAT,
    version: CHANGES_VERSION,
    createdAt: new Date().toISOString(),
    device: me.id,
    deviceName: me.name,
    baseExportedAt: open.payload.exportedAt,
    changes: open.changes,
  };
  const text = await encryptChangesFile(JSON.stringify(payload), open.key, parseBackupFile(stored.text));
  return { name, text, count: open.changes.length };
}

async function handle(request: Request): Promise<Responses[Request['type']]> {
  switch (request.type) {
    case 'status':
      return status();
    case 'unlock':
      return unlock(request.password, request.candidate);
    case 'lock':
      await lock();
      return status();
    case 'list': {
      const open = await requireVault();
      const page = request.tabId === undefined ? null : await tabPage(request.tabId);
      const entries = [...open.entries].sort(byPinnedThenLabel);
      return {
        entries: entries.map(summarize),
        page: page ? { host: page.host, secure: page.secure } : null,
        matchIds: page ? matchingLogins(entries, page.host).map((e) => e.id) : [],
      };
    }
    case 'reveal': {
      const open = await requireVault();
      const entry = findEntry(open.entries, request.id);
      const t = request.target;
      if (t.what === 'username') return { value: entry.username ?? '' };
      if (t.what === 'primary') {
        if (entry.kind === 'passkey') throw new Failure("A passkey's private key can't be copied.");
        return { value: entry.secret };
      }
      const field =
        entry.secretFields.find((f) => f.key === t.key) ?? entry.fields.find((f) => f.key === t.key);
      if (!field) throw new Failure('That field is empty.');
      return { value: field.value };
    }
    case 'totp': {
      const open = await requireVault();
      const entry = findEntry(open.entries, request.id);
      const params = entry.totp ? parseTotp(entry.totp) : null;
      if (!params) throw new Failure("This item's 2FA key can't be read.");
      return generateTotp(params);
    }
    case 'fill':
      return fill(request.id, request.tabId, request.accepted);
    case 'copied':
      return { clearInSeconds: await scheduleClipboardClear() };
    case 'import': {
      let opened: Opened;
      try {
        opened = await openWithPassword(request.text, request.password);
      } catch (error) {
        const { message, code } = describeOpenError(error);
        throw new Failure(message, code);
      }
      const current = await useVault();
      await store(opened, request.text, request.source, current ? { key: current.key, kdfId: current.kdfId } : null);
      return status();
    }
    case 'refresh':
      return refresh(request.candidate);
    case 'settings': {
      const settings = sanitizeSettings({ ...(await readSettings()), ...request.settings });
      await writeSettings(settings);
      await applyAutoLock();
      await syncInlineScript();
      return status();
    }
    case 'forget':
      await lock();
      await clearVault();
      await clearLog();
      await removeDevice();
      await clearFolder().catch(() => undefined);
      return status();
    case 'health': {
      const open = await requireVault();
      const items: Record<string, HealthItem> = {};
      for (const e of open.entries) {
        const s = summarize(e);
        items[e.id] = { id: e.id, label: e.label, sub: e.username || s.domains[0] || s.kindTitle };
      }
      return { report: computeHealth(open.entries.filter((e) => e.kind !== 'passkey')), items };
    }
    case 'save-login': {
      const open = await requireVault();
      if (open.stale) {
        throw new Failure(
          'Changes made earlier in this browser are locked with your old backup password. Discard them first (Settings).',
        );
      }
      const problem = validateLogin(request.fields);
      if (problem) throw new Failure(problem);
      const current = request.id === null ? null : findEntry(open.entries, request.id);
      if (current && current.kind !== 'login') throw new Failure('Only logins can be edited here.');
      if (open.changes.length >= MAX_PENDING_CHANGES) {
        throw new Failure('Too many changes are waiting for your phone. Apply them there first.');
      }
      const entryId = current?.id ?? newEntryId();
      const next = recordEdit(open.changes, current, request.fields, { change: newChangeId(), entry: entryId });
      if (next.length !== open.changes.length) await writeLog(next, open.key, open.kdfId);
      return { id: entryId, status: await status() };
    }
    case 'changes': {
      const open = await requireVault();
      const orphans = new Set(orphanedChanges(open.payload.entries, open.changes).map((c) => c.id));
      return {
        changes: open.changes.map((c) => summarizeChange(open.payload.entries, orphans, c)).reverse(),
        stale: open.stale,
      };
    }
    case 'discard-changes': {
      const open = await openVault();
      if (!open || open.stale) {
        // Without the key, or with a log made for another key, it can only be dropped whole.
        if (request.ids) throw open ? new Failure('Discard all changes instead.') : LOCKED;
        await clearLog();
        return status();
      }
      const drop = new Set(request.ids ?? open.changes.map((c) => c.id));
      await writeLog(open.changes.filter((c) => !drop.has(c.id)), open.key, open.kdfId);
      return status();
    }
    case 'changes-file':
      return changesFile();
    case 'site-access-changed':
      await syncInlineScript();
      return status();
    case 'device-setup': {
      const open = await requireVault();
      await setupDevice(request, open.key, open.kdfId);
      return status();
    }
    case 'device-unlock':
      return deviceUnlock(request.prf, request.candidate);
    case 'device-remove':
      await removeDevice();
      return status();
    case 'strength':
      // Here so the 380 KB common-password list loads in the worker only, not in every popup.
      return estimatePasswordStrength(request.password.slice(0, 256));
  }
}

/** In-page suggestions: answered only about the sender's own frame, never another site's. */
async function handleInline(
  request: InlineRequest,
  sender: chrome.runtime.MessageSender,
): Promise<InlineResponses[InlineRequest['type']]> {
  const tabId = sender.tab?.id;
  const frameId = sender.frameId;
  const page = pageInfo(sender.url);
  const settings = await readSettings();
  if (!settings.inlineSuggestions || tabId === undefined || frameId === undefined || !page || !page.secure) {
    if (request.type === 'inline-query') return { state: 'off' };
    throw new Failure('Not available here.');
  }
  switch (request.type) {
    case 'inline-query': {
      const open = await openVault();
      if (!open) return { state: 'locked' };
      const logins = matchingLogins(open.entries, page.host).filter((e) => summarize(e).fillable);
      if (logins.length === 0) return { state: 'none' };
      return {
        state: 'ready',
        logins: logins.slice(0, 8).map((e) => ({ id: e.id, label: e.label, username: e.username ?? '' })),
      };
    }
    case 'inline-fill': {
      const open = await requireVault();
      // Only a login saved for this frame's own site; no "fill anyway" from inside a page.
      const entry = matchingLogins(open.entries, page.host).find((e) => e.id === request.id);
      if (!entry) throw new Failure('That login is not saved for this site.');
      const res = await fillLogin(entry, page, { tabId, frameIds: [frameId] });
      return { filled: res.result === 'filled', totpCopied: res.result === 'filled' && res.totpCopied };
    }
    case 'inline-unlock':
      await chrome.action.openPopup().catch(() => undefined);
      return { opened: true };
  }
}

const PAGE_PREFIX = chrome.runtime.getURL('');
const OFFSCREEN_URL = chrome.runtime.getURL('offscreen.html');

function reply(work: Promise<unknown>, sendResponse: (r: unknown) => void) {
  work.then(
    (data) => sendResponse({ ok: true, data }),
    (error: unknown) => {
      const failure =
        error instanceof Failure ? error : new Failure(error instanceof Error ? error.message : String(error));
      sendResponse({ ok: false, error: failure.message, code: failure.code } satisfies Reply<'status'>);
    },
  );
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const msg = message as { type?: unknown; target?: unknown } | null;
  if (!msg || typeof msg.type !== 'string') return false;

  // The extension's own pages.
  if (sender.url?.startsWith(PAGE_PREFIX)) {
    if (msg.target === 'worker') {
      if (sender.url !== OFFSCREEN_URL) return false;
      const o = msg as OffscreenMessage;
      if (o.type === 'clipboard-job') sendResponse(takeClipboardJob());
      else if (o.type === 'clipboard-done') {
        onClipboardDone(o.ok === true);
        // Answer so the channel closes before the worker closes the document.
        sendResponse(true);
      }
      return false;
    }
    reply(handle(msg as Request), sendResponse);
    return true;
  }

  // Content script (in-page suggestions) in a page's frame: inline-* requests only.
  if (sender.tab && (msg.type === 'inline-query' || msg.type === 'inline-fill' || msg.type === 'inline-unlock')) {
    reply(handleInline(msg as InlineRequest, sender), sendResponse);
    return true;
  }
  return false;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === LOCK_ALARM) void isUnlocked();
  if (alarm.name === CLIPBOARD_ALARM) void clearClipboard();
});

// Lock when the computer's screen locks.
chrome.idle.onStateChanged.addListener((state) => {
  if (state === 'locked') void lock();
});

const MENU_FILL = 'secret-vault-fill';

async function setUp() {
  // Firefox has no access levels: there, content scripts can't reach session storage anyway.
  await chrome.storage.session.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({ id: MENU_FILL, title: 'Fill from Secret Vault', contexts: ['editable'] });
  await syncInlineScript().catch(() => undefined);
}

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await setUp();
  if (reason === 'install') await chrome.runtime.openOptionsPage();
});

chrome.runtime.onStartup.addListener(() => void setUp());

chrome.permissions.onRemoved.addListener(() => void syncInlineScript().catch(() => undefined));
chrome.permissions.onAdded.addListener(() => void syncInlineScript().catch(() => undefined));

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_FILL) void quickFill(tab);
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'fill-login') void quickFill(tab);
});
