import type { PasswordHistoryItem, SecretSummary } from '../types';
import { MAX_HISTORY, normalizeWebsites } from '../vault/vaultHelpers';
import { resolveEntryKind } from '../vault/templates';

/**
 * Changes files: logins added or edited in the Secret Vault Chrome extension
 * (extension/), on their way to the phone, the main copy.
 *
 * The extension keeps an ordered log of changes and writes it, encrypted with the key of the
 * backup it had loaded (backupCrypto: format `secret-vault-changes`), into the backup folder
 * or a file the user moves. The app shows what changed, applies what the user confirms and
 * records every change id it has handled (applied or declined) in its backups
 * (`handledChanges`), which is how the extension's log empties.
 *
 * Conflicts: an update carries the `updatedAt` of the item it was made against. Applying a
 * change sets `updatedAt = change.at`, so a second edit made in the browser before the phone
 * caught up chains onto the first; anything else means the item changed on the phone too.
 *
 * Port of the extension's src/shared/changes.ts (parsing): keep them in step.
 */
export const CHANGES_PAYLOAD_FORMAT = 'secret-vault-changes';
export const CHANGES_PAYLOAD_VERSION = 1;
/** `SecretVault-changes-<browser id>.svchanges`, as the extension names it. */
export const CHANGES_FILE_NAME = /^SecretVault-changes-[A-Za-z0-9]{1,32}( \(\d+\))?\.svchanges$/;

export type LoginFields = {
  label: string;
  username: string;
  password: string;
  websites: string[];
  notes: string;
};

export type BrowserChange =
  | { id: string; op: 'create'; entryId: string; at: string; kind: 'login'; fields: LoginFields }
  | {
      id: string;
      op: 'update';
      entryId: string;
      at: string;
      baseUpdatedAt: string;
      set: Partial<LoginFields>;
    };

export type ChangesPayload = {
  format: typeof CHANGES_PAYLOAD_FORMAT;
  version: typeof CHANGES_PAYLOAD_VERSION;
  createdAt: string;
  device: string;
  deviceName: string;
  baseExportedAt: string;
  changes: BrowserChange[];
};

/** Most changes read from one file (the extension stops at 200). */
const MAX_CHANGES = 500;
const ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const LIMITS: Record<'label' | 'username' | 'password' | 'notes', number> = {
  label: 200,
  username: 500,
  password: 4096,
  notes: 20000,
};

function parseFields(raw: unknown, partial: boolean): Partial<LoginFields> | null {
  if (!isObj(raw)) return null;
  const out: Partial<LoginFields> = {};
  for (const key of ['label', 'username', 'password', 'notes'] as const) {
    const v = raw[key];
    if (v === undefined && partial) continue;
    if (!isStr(v) || v.length > LIMITS[key]) return null;
    out[key] = v;
  }
  if (raw.websites !== undefined || !partial) {
    if (!Array.isArray(raw.websites) || !raw.websites.every(isStr) || raw.websites.length > 100) {
      return null;
    }
    out.websites = raw.websites as string[];
  }
  return out;
}

/** Strict: one malformed change rejects the file (same rule as backups). */
export function parseChangesPayload(json: string): ChangesPayload | null {
  try {
    const p = JSON.parse(json) as unknown;
    if (
      !isObj(p) ||
      p.format !== CHANGES_PAYLOAD_FORMAT ||
      p.version !== CHANGES_PAYLOAD_VERSION ||
      !Array.isArray(p.changes) ||
      p.changes.length > MAX_CHANGES
    ) {
      return null;
    }
    if (!isStr(p.device) || !isStr(p.createdAt)) return null;
    const changes: BrowserChange[] = [];
    for (const c of p.changes) {
      if (
        !isObj(c) ||
        !isStr(c.id) ||
        !ID_PATTERN.test(c.id) ||
        !isStr(c.entryId) ||
        !ID_PATTERN.test(c.entryId) ||
        !isStr(c.at)
      ) {
        return null;
      }
      if (c.op === 'create' && c.kind === 'login') {
        const fields = parseFields(c.fields, false);
        if (!fields) return null;
        changes.push({
          id: c.id,
          op: 'create',
          entryId: c.entryId,
          at: c.at,
          kind: 'login',
          fields: fields as LoginFields,
        });
      } else if (c.op === 'update' && isStr(c.baseUpdatedAt)) {
        const set = parseFields(c.set, true);
        if (!set) return null;
        changes.push({
          id: c.id,
          op: 'update',
          entryId: c.entryId,
          at: c.at,
          baseUpdatedAt: c.baseUpdatedAt,
          set,
        });
      } else {
        return null;
      }
    }
    return {
      format: CHANGES_PAYLOAD_FORMAT,
      version: CHANGES_PAYLOAD_VERSION,
      createdAt: p.createdAt,
      device: p.device,
      deviceName: isStr(p.deviceName) ? p.deviceName.slice(0, 100) : '',
      baseExportedAt: isStr(p.baseExportedAt) ? p.baseExportedAt : '',
      changes,
    };
  } catch {
    return null;
  }
}

export type ChangedField = keyof LoginFields;

/**
 * - ready: applies cleanly
 * - conflict: the item changed on the phone since the browser saw it (applied only if the user ticks it)
 * - missing: the item is gone (deleted, or in Recently deleted)
 * - not-login: the id now belongs to something that isn't a login
 * - exists: a "new login" whose id already exists (applied before)
 */
export type ChangeStatus = 'ready' | 'conflict' | 'missing' | 'not-login' | 'exists';

export type ChangePlanItem = {
  changeId: string;
  op: 'create' | 'update';
  entryId: string;
  /** The item's name after the change. */
  label: string;
  /** For updates: its name now, when the change renames it. */
  previousLabel?: string;
  fields: ChangedField[];
  status: ChangeStatus;
  at: string;
};

type PlanEntry = Pick<SecretSummary, 'id' | 'label' | 'kind' | 'username' | 'websites' | 'updatedAt'>;

/**
 * What each not-yet-handled change would do, in file order. `include`: conflicts the user
 * chose to apply anyway (later edits of the same item then chain onto them).
 */
export function planChanges(
  entries: readonly PlanEntry[],
  changes: readonly BrowserChange[],
  handled: ReadonlySet<string>,
  include: ReadonlySet<string> = new Set(),
): ChangePlanItem[] {
  const state = new Map(
    entries.map((e) => [e.id, { updatedAt: e.updatedAt, login: resolveEntryKind(e) === 'login', label: e.label }]),
  );
  const items: ChangePlanItem[] = [];
  for (const change of changes) {
    if (handled.has(change.id)) continue;
    if (change.op === 'create') {
      const exists = state.has(change.entryId);
      items.push({
        changeId: change.id,
        op: 'create',
        entryId: change.entryId,
        label: change.fields.label,
        fields: ['label', 'username', 'password', 'websites', 'notes'].filter((k) =>
          k === 'websites' ? change.fields.websites.length > 0 : !!change.fields[k as Exclude<ChangedField, 'websites'>],
        ) as ChangedField[],
        status: exists ? 'exists' : 'ready',
        at: change.at,
      });
      if (!exists) state.set(change.entryId, { updatedAt: change.at, login: true, label: change.fields.label });
      continue;
    }
    const target = state.get(change.entryId);
    let status: ChangeStatus;
    if (!target) status = 'missing';
    else if (!target.login) status = 'not-login';
    else status = target.updatedAt === change.baseUpdatedAt ? 'ready' : 'conflict';
    items.push({
      changeId: change.id,
      op: 'update',
      entryId: change.entryId,
      label: change.set.label ?? target?.label ?? '',
      previousLabel: change.set.label !== undefined && target ? target.label : undefined,
      fields: Object.keys(change.set) as ChangedField[],
      status,
      at: change.at,
    });
    if (target && (status === 'ready' || (status === 'conflict' && include.has(change.id)))) {
      target.updatedAt = change.at;
      if (change.set.label !== undefined) target.label = change.set.label;
    }
  }
  return items;
}

/** Will this plan item be applied? */
export function willApply(item: ChangePlanItem, include: ReadonlySet<string>): boolean {
  return item.status === 'ready' || (item.status === 'conflict' && include.has(item.changeId));
}

/** "GitHub", then "GitHub (Chrome)", "GitHub (Chrome 2)"… (the editor refuses duplicate names). */
export function uniqueLabel(label: string, taken: readonly string[], ownId?: string, ids?: readonly string[]): string {
  const norm = (s: string) => s.trim().toLocaleLowerCase();
  const used = new Set(
    taken.filter((_, i) => !ownId || !ids || ids[i] !== ownId).map(norm),
  );
  const base = label.trim() || 'Login';
  if (!used.has(norm(base))) return base;
  let candidate = `${base} (Chrome)`;
  let n = 2;
  while (used.has(norm(candidate))) {
    candidate = `${base} (Chrome ${n})`;
    n += 1;
  }
  return candidate;
}

/**
 * The entry after an update: metadata, primary value and history. Websites are normalized
 * like the editor does; app ids already on the entry are kept by the extension.
 */
export function mergeUpdate(
  summary: SecretSummary,
  secret: string,
  history: PasswordHistoryItem[],
  change: Extract<BrowserChange, { op: 'update' }>,
  now: string,
): { summary: SecretSummary; secret: string; history: PasswordHistoryItem[] } {
  const s = change.set;
  const next: SecretSummary = { ...summary, updatedAt: change.at };
  if (s.label !== undefined) next.label = s.label.trim() || summary.label;
  if (s.username !== undefined) next.username = s.username.trim() || undefined;
  if (s.notes !== undefined) next.notes = s.notes.trim() || undefined;
  if (s.websites !== undefined) {
    const websites = normalizeWebsites(s.websites.join(' '));
    next.websites = websites.length > 0 ? websites : undefined;
  }
  let nextSecret = secret;
  let nextHistory = history;
  if (s.password !== undefined && s.password !== secret) {
    if (secret) nextHistory = [{ value: secret, replacedAt: now }, ...history].slice(0, MAX_HISTORY);
    nextSecret = s.password;
    next.passwordChangedAt = change.at;
    // Dismissed health warnings were about the old password.
    next.healthIgnored = undefined;
    // A code-only login gains a password.
    next.codeOnly = s.password ? undefined : summary.codeOnly;
  }
  next.historyCount = nextHistory.length;
  return { summary: next, secret: nextSecret, history: nextHistory };
}
