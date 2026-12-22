/**
 * Edits made in the browser, on their way to the phone.
 *
 * The phone is the main copy, so the browser never rewrites the vault: it keeps an ordered
 * log of changes (create a login, update fields of an item) that is shown on top of the
 * loaded backup, and hands the log to the phone as an encrypted "changes file"
 * (`*.svchanges`, same envelope and key as the backup it was made from, format
 * `secret-vault-changes`). The app applies the changes after the user reviews them and lists
 * the change ids it has handled in its next backups (`handledChanges`), which is how the log
 * here gets emptied.
 *
 * Conflicts: every update carries the `updatedAt` of the item it was made against. The app
 * applies a change with `updatedAt = change.at`, so a second edit made in the browser before
 * the phone caught up chains onto the first; anything else (edited on the phone meanwhile) is
 * shown as a conflict there. The app's port is src/backup/changesData.ts: keep them in step.
 */
import { isAppValue, webDomains } from './sites';
import type { VaultEntry } from './vault';

export const CHANGES_FORMAT = 'secret-vault-changes';
export const CHANGES_VERSION = 1;
/** Most changes kept waiting; editing refuses beyond this until the phone catches up. */
export const MAX_PENDING_CHANGES = 200;

/** What a login form edits. */
export type LoginFields = {
  label: string;
  username: string;
  password: string;
  websites: string[];
  notes: string;
};

export type Change =
  | { id: string; op: 'create'; entryId: string; at: string; kind: 'login'; fields: LoginFields }
  | { id: string; op: 'update'; entryId: string; at: string; baseUpdatedAt: string; set: Partial<LoginFields> };

/** Decrypted content of a changes file. */
export type ChangesPayload = {
  format: typeof CHANGES_FORMAT;
  version: typeof CHANGES_VERSION;
  createdAt: string;
  /** Random id of this browser profile, so the app can tell sources apart. */
  device: string;
  deviceName: string;
  /** exportedAt of the backup the browser had loaded. */
  baseExportedAt: string;
  changes: Change[];
};

const ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const HOST_PATTERN = /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/;

/** Port of the app's normalizeWebsites: free text to bare host names / package names. */
export function normalizeWebsites(raw: string): string[] {
  const result: string[] = [];
  for (const token of raw.split(/[\s,]+/)) {
    let item = token.trim().toLowerCase();
    if (!item) continue;
    item = item.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
    item = item.split(/[/?#]/)[0] ?? '';
    const at = item.lastIndexOf('@');
    if (at >= 0) item = item.slice(at + 1);
    item = item.replace(/:\d*$/, '');
    item = item.replace(/\.+$/, '');
    item = item.replace(/^www\./, '');
    if (!HOST_PATTERN.test(item)) continue;
    if (!result.includes(item)) result.push(item);
  }
  return result;
}

/** Like the app: labels and notes are trimmed (notes keep their line breaks), passwords never. */
export function cleanFields(fields: LoginFields): LoginFields {
  return {
    label: fields.label.trim().replace(/\s+/g, ' '),
    username: fields.username.trim().replace(/\s+/g, ' '),
    password: fields.password,
    // Normalized here too (not only in the popup): the worker never stores a raw URL.
    websites: normalizeWebsites(fields.websites.join(' ')),
    notes: fields.notes.trim(),
  };
}

function newLogin(change: Extract<Change, { op: 'create' }>): VaultEntry {
  const f = change.fields;
  return {
    id: change.entryId,
    label: f.label,
    kind: 'login',
    username: f.username || undefined,
    websites: f.websites,
    appCertKeys: [],
    tags: [],
    collection: undefined,
    notes: f.notes || undefined,
    pinned: false,
    createdAt: change.at,
    updatedAt: change.at,
    passwordChangedAt: change.at,
    fields: [],
    secret: f.password,
    secretFields: [],
    totp: null,
    pending: true,
  };
}

function applyUpdate(entry: VaultEntry, change: Extract<Change, { op: 'update' }>): VaultEntry {
  const s = change.set;
  const next: VaultEntry = { ...entry, updatedAt: change.at, pending: true };
  if (s.label !== undefined) next.label = s.label;
  if (s.username !== undefined) next.username = s.username || undefined;
  const sites = s.websites;
  if (sites !== undefined) {
    // App ids (edited only on the phone) stay as they were.
    const apps = entry.websites.filter((w) => isAppValue(w, entry.appCertKeys));
    next.websites = [...sites, ...apps.filter((a) => !sites.includes(a))];
  }
  if (s.notes !== undefined) next.notes = s.notes || undefined;
  if (s.password !== undefined && s.password !== entry.secret) {
    next.secret = s.password;
    next.passwordChangedAt = change.at;
    // Dismissed health warnings were about the old password (app rule).
    delete next.healthIgnored;
  }
  return next;
}

/** The vault as the browser shows it: the backup with the pending changes on top, in order. */
export function applyChanges(entries: readonly VaultEntry[], changes: readonly Change[]): VaultEntry[] {
  const out = [...entries];
  for (const change of changes) {
    const index = out.findIndex((e) => e.id === change.entryId);
    if (change.op === 'create') {
      if (index < 0) out.push(newLogin(change));
    } else if (index >= 0) {
      out[index] = applyUpdate(out[index] as VaultEntry, change);
    }
  }
  return out;
}

/** Changes the phone hasn't handled yet. */
export function withoutHandled(changes: readonly Change[], handled: readonly string[]): Change[] {
  if (handled.length === 0) return [...changes];
  const done = new Set(handled);
  return changes.filter((c) => !done.has(c.id));
}

/** Updates whose item the phone no longer has (deleted there). */
export function orphanedChanges(entries: readonly VaultEntry[], changes: readonly Change[]): Change[] {
  const ids = new Set(entries.map((e) => e.id));
  for (const c of changes) if (c.op === 'create') ids.add(c.entryId);
  return changes.filter((c) => c.op === 'update' && !ids.has(c.entryId));
}

function same(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Adds an edit to the log. `current` is the item as shown (backup + earlier changes), or
 * null for a new login. Only fields that differ are recorded; returns the log unchanged
 * when nothing does.
 */
export function recordEdit(
  log: readonly Change[],
  current: VaultEntry | null,
  input: LoginFields,
  ids: { change: string; entry: string },
  now: Date = new Date(),
): Change[] {
  const fields = cleanFields(input);
  const at = now.toISOString();
  if (!current) {
    return [...log, { id: ids.change, op: 'create', entryId: ids.entry, at, kind: 'login', fields }];
  }
  if (current.kind === 'passkey') throw new Error("Passkeys can't be edited.");
  const set: Partial<LoginFields> = {};
  if (fields.label !== current.label) set.label = fields.label;
  if (fields.username !== (current.username ?? '')) set.username = fields.username;
  if (fields.password !== current.secret) set.password = fields.password;
  if (fields.notes !== (current.notes ?? '')) set.notes = fields.notes;
  if (!same(fields.websites, webDomains(current.websites, current.appCertKeys))) set.websites = fields.websites;
  if (Object.keys(set).length === 0) return [...log];
  return [...log, { id: ids.change, op: 'update', entryId: current.id, at, baseUpdatedAt: current.updatedAt, set }];
}

export function validateLogin(fields: LoginFields): string | null {
  const f = cleanFields(fields);
  if (!f.label) return 'Give the login a name.';
  if (!f.password && !f.username) return 'Enter a username or a password.';
  if (f.label.length > 200 || f.username.length > 500 || f.password.length > 4096 || f.notes.length > 20000) {
    return 'That is too long to save.';
  }
  return null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

function parseFields(raw: unknown, partial: boolean): Partial<LoginFields> | null {
  if (!isObj(raw)) return null;
  const out: Partial<LoginFields> = {};
  for (const key of ['label', 'username', 'password', 'notes'] as const) {
    const v = raw[key];
    if (v === undefined && partial) continue;
    if (!isStr(v)) return null;
    out[key] = v;
  }
  if (raw.websites !== undefined || !partial) {
    if (!Array.isArray(raw.websites) || !raw.websites.every(isStr)) return null;
    out.websites = raw.websites as string[];
  }
  return out;
}

/** Strict: one malformed change rejects the file (same rule as backups). */
export function parseChangesPayload(json: string): ChangesPayload | null {
  try {
    const p = JSON.parse(json) as unknown;
    if (!isObj(p) || p.format !== CHANGES_FORMAT || p.version !== CHANGES_VERSION || !Array.isArray(p.changes)) {
      return null;
    }
    if (!isStr(p.device) || !isStr(p.createdAt)) return null;
    const changes: Change[] = [];
    for (const c of p.changes) {
      if (!isObj(c) || !isStr(c.id) || !ID_PATTERN.test(c.id) || !isStr(c.entryId) || !ID_PATTERN.test(c.entryId)) {
        return null;
      }
      if (!isStr(c.at)) return null;
      if (c.op === 'create' && c.kind === 'login') {
        const fields = parseFields(c.fields, false);
        if (!fields) return null;
        changes.push({ id: c.id, op: 'create', entryId: c.entryId, at: c.at, kind: 'login', fields: fields as LoginFields });
      } else if (c.op === 'update' && isStr(c.baseUpdatedAt)) {
        const set = parseFields(c.set, true);
        if (!set) return null;
        changes.push({ id: c.id, op: 'update', entryId: c.entryId, at: c.at, baseUpdatedAt: c.baseUpdatedAt, set });
      } else {
        return null;
      }
    }
    return {
      format: CHANGES_FORMAT,
      version: CHANGES_VERSION,
      createdAt: p.createdAt,
      device: p.device,
      deviceName: isStr(p.deviceName) ? p.deviceName : '',
      baseExportedAt: isStr(p.baseExportedAt) ? p.baseExportedAt : '',
      changes,
    };
  } catch {
    return null;
  }
}

/** Random id like the app's (`secret_<uuid>`). */
export function newEntryId(): string {
  return `secret_${crypto.randomUUID()}`;
}

export function newChangeId(): string {
  return `chg_${crypto.randomUUID()}`;
}
