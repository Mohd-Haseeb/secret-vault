import {
  AttachmentMeta,
  EntryField,
  HealthIssue,
  PasswordHistoryItem,
  SecretSummary,
} from '../types';
import { sanitizeAppCerts } from '../vault/appCerts';
import { ENTRY_TEMPLATES } from '../vault/templates';

/** An attached file as the payload lists it: its metadata and the key that opens it. */
export type BackupAttachment = AttachmentMeta & { key: string };

export type BackupEntry = {
  summary: SecretSummary;
  secret: string;
  secretFields: EntryField[];
  totp: string | null;
  history: PasswordHistoryItem[];
  /**
   * Attached files; the sealed bytes are in the envelope. Optional and additive: absent for
   * entries without files, and older app versions ignore it.
   */
  attachments?: BackupAttachment[];
};

export type BackupPayload = {
  exportedAt: string;
  appVersion: string;
  entries: BackupEntry[];
  /**
   * Ids of Chrome-extension changes this vault has handled (src/backup/changesData.ts), so
   * the extension can drop them from its log. Optional and additive: restore ignores it.
   */
  handledChanges?: string[];
  /** Set when reading: entries left out because they are damaged. Absent when all were fine. */
  damagedEntries?: number;
};

export function buildBackupPayload(
  entries: BackupEntry[],
  appVersion: string,
  now: Date = new Date(),
  handledChanges: readonly string[] = [],
): BackupPayload {
  return {
    exportedAt: now.toISOString(),
    appVersion,
    ...(handledChanges.length > 0 ? { handledChanges: [...handledChanges] } : {}),
    entries: entries.map((entry) => {
      const {
        lastViewedAt: _v,
        lastCopiedAt: _c,
        lastAutofilledAt: _a,
        deletedAt: _d,
        // Device-local UI state ("New" marker on one-tap saves), never part of a backup.
        needsReview: _r,
        // Listed beside the summary with their keys: an older app restoring the summary must
        // not end up with a list of files it never wrote.
        attachments: _f,
        ...summary
      } = entry.summary;
      return { ...entry, summary };
    }),
  };
}

export function backupFileName(now: Date = new Date()): string {
  return `secret-vault-${now.toISOString().slice(0, 10)}.svbackup`;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

const isStr = (v: unknown): v is string => typeof v === 'string';

/**
 * Ids become secure-store key names. Ids this app creates already match, and
 * anything else could collide with another entry's keys once normalized.
 */
const ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

const strArray = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.every(isStr) ? v : undefined;
const optStr = (v: unknown): string | undefined => (isStr(v) ? v : undefined);
const isField = (f: unknown): f is EntryField =>
  isObj(f) && isStr(f.key) && isStr(f.label) && isStr(f.value);

const HEALTH_ISSUES: readonly HealthIssue[] = ['weak', 'common', 'reused', 'old'];

/** Dismissed warnings; unknown values are dropped. */
function readHealthIgnored(raw: unknown): HealthIssue[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const issues = HEALTH_ISSUES.filter((issue) => raw.includes(issue));
  return issues.length > 0 ? issues : undefined;
}

/**
 * Damaged items are kept (with blanks) rather than dropped, so the restore can say how many
 * files it couldn't bring back; it validates each one before using it.
 */
function readAttachments(raw: unknown): BackupAttachment[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return raw.map((item: unknown) => {
    const a = isObj(item) ? item : {};
    return {
      id: isStr(a.id) ? a.id : '',
      name: isStr(a.name) ? a.name : 'file',
      mime: isStr(a.mime) ? a.mime : 'application/octet-stream',
      size: typeof a.size === 'number' ? a.size : -1,
      addedAt: isStr(a.addedAt) ? a.addedAt : '',
      key: isStr(a.key) ? a.key : '',
    };
  });
}

function sanitizeEntry(raw: unknown): BackupEntry | null {
  if (!isObj(raw) || !isObj(raw.summary) || !isStr(raw.secret)) return null;
  const s = raw.summary;
  if (
    !isStr(s.id) ||
    !ID_PATTERN.test(s.id) ||
    !isStr(s.label) ||
    !isStr(s.createdAt) ||
    !isStr(s.updatedAt)
  ) {
    return null;
  }
  // Unknown fields are kept (newer app versions), known ones must have the
  // right type: a malformed field is dropped rather than crashing later.
  const summary = {
    ...s,
    tags: Array.isArray(s.tags) ? s.tags.filter(isStr) : [],
    pinned: typeof s.pinned === 'boolean' ? s.pinned : false,
    collection: optStr(s.collection),
    notes: optStr(s.notes),
    username: optStr(s.username),
    websites: strArray(s.websites),
    // Optional, additive (no format version bump): malformed values are dropped.
    appCerts: sanitizeAppCerts(s.appCerts, strArray(s.websites)),
    kind: isStr(s.kind) && Object.prototype.hasOwnProperty.call(ENTRY_TEMPLATES, s.kind)
      ? s.kind
      : undefined,
    fields: Array.isArray(s.fields) ? s.fields.filter(isField) : undefined,
    secretFieldKeys: strArray(s.secretFieldKeys),
    hasTotp: typeof s.hasTotp === 'boolean' ? s.hasTotp : undefined,
    // Code-only only makes sense with a 2FA key; anything else is dropped.
    codeOnly: s.codeOnly === true && s.hasTotp === true ? true : undefined,
    healthIgnored: readHealthIgnored(s.healthIgnored),
    deletedAt: undefined,
  } as unknown as SecretSummary;
  // Derived from the files actually restored, never taken from the summary.
  delete summary.attachments;

  const secretFields = Array.isArray(raw.secretFields)
    ? (raw.secretFields as unknown[]).filter(
        (f): f is EntryField =>
          isObj(f) && isStr(f.key) && isStr(f.label) && isStr(f.value),
      )
    : [];
  if (summary.kind === 'passkey') {
    // A passkey is useless (and its key unusable) without these: leave it out rather than
    // restore a half entry.
    const keys = new Set((summary.fields ?? []).map((f) => (f.value ? f.key : '')));
    if (!raw.secret || !keys.has('rpId') || !keys.has('credentialId') || !keys.has('userHandle')) {
      return null;
    }
  }
  const history = Array.isArray(raw.history)
    ? (raw.history as unknown[]).filter(
        (h): h is PasswordHistoryItem =>
          isObj(h) && isStr(h.value) && isStr(h.replacedAt),
      )
    : [];
  const attachments = readAttachments(raw.attachments);
  return {
    summary,
    secret: raw.secret,
    secretFields,
    totp: isStr(raw.totp) && raw.totp ? raw.totp : null,
    history,
    ...(attachments ? { attachments } : {}),
  };
}

/**
 * One damaged entry must not cost the user the others (this may be their only copy): it is left
 * out and counted, so the restore can say so. Null when nothing in the file is usable.
 */
export function parseBackupPayload(json: string): BackupPayload | null {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!isObj(parsed) || !Array.isArray(parsed.entries)) return null;
    const entries = parsed.entries
      .map(sanitizeEntry)
      .filter((entry): entry is BackupEntry => entry !== null);
    const damagedEntries = parsed.entries.length - entries.length;
    if (damagedEntries > 0 && entries.length === 0) return null;
    return {
      ...(damagedEntries > 0 ? { damagedEntries } : {}),
      exportedAt: isStr(parsed.exportedAt) ? parsed.exportedAt : '',
      appVersion: isStr(parsed.appVersion) ? parsed.appVersion : '',
      entries,
    };
  } catch {
    return null;
  }
}

function normalizeLabel(label: string) {
  return label.trim().toLocaleLowerCase();
}

/**
 * Merge rules: skip ids that already exist; rename label collisions to
 * "<label> (imported)" (then "(imported 2)"…). Returns entries to write.
 */
export function planBackupMerge(
  existing: Pick<SecretSummary, 'id' | 'label'>[],
  incoming: BackupEntry[],
): { toWrite: BackupEntry[]; skippedExisting: number; renamed: number } {
  const ids = new Set(existing.map((e) => e.id));
  const labels = new Set(existing.map((e) => normalizeLabel(e.label)));
  const toWrite: BackupEntry[] = [];
  let skippedExisting = 0;
  let renamed = 0;

  for (const entry of incoming) {
    if (ids.has(entry.summary.id)) {
      skippedExisting += 1;
      continue;
    }
    let label = entry.summary.label;
    if (labels.has(normalizeLabel(label))) {
      let candidate = `${entry.summary.label} (imported)`;
      let n = 2;
      while (labels.has(normalizeLabel(candidate))) {
        candidate = `${entry.summary.label} (imported ${n})`;
        n += 1;
      }
      label = candidate;
      renamed += 1;
    }
    ids.add(entry.summary.id);
    labels.add(normalizeLabel(label));
    toWrite.push({ ...entry, summary: { ...entry.summary, label } });
  }
  return { toWrite, skippedExisting, renamed };
}
