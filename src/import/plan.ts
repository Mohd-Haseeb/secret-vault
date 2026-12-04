import { SecretDraft, SecretSummary } from '../types';
import { resolveEntryKind } from '../vault/templates';
import { createEmptyDraft, normalizeLabelForComparison } from '../vault/vaultHelpers';
import { websitesFromUrls } from './normalize';
import { ImportItem, ImportPlanItem, ParsedImport } from './types';

export const SKIP_REASON_TEXT = {
  identity: 'Identities aren’t supported',
  unsupported: 'Unsupported item type',
  empty: 'No password or note',
} as const;

function formatExpiry(month: string, year: string): string {
  const m = month.trim();
  const y = year.trim();
  if (!m && !y) return '';
  const mm = m.length === 1 ? `0${m}` : m;
  const yy = y.length === 4 ? y.slice(2) : y;
  return [mm, yy].filter(Boolean).join('/');
}

function setField(fields: { key: string; value: string }[], key: string, value: string) {
  const field = fields.find((item) => item.key === key);
  if (field) field.value = value;
}

const FALLBACK_LABEL = { login: 'Imported login', note: 'Imported note', card: 'Imported card' } as const;

/** Turns one parsed item into a draft (label not yet made unique). */
export function itemToDraft(item: ImportItem): SecretDraft {
  const draft = createEmptyDraft(item.kind);
  const websites = item.kind === 'login' ? websitesFromUrls(item.urls) : [];
  draft.label = item.label.trim() || websites[0] || FALLBACK_LABEL[item.kind];
  draft.secret = item.secret;
  draft.notes = item.notes;
  draft.collection = item.folder;
  draft.tags = item.tags.join(',');
  if (item.kind === 'login') {
    draft.username = item.username;
    draft.websites = websites.join(' ');
    draft.totp = item.totp;
  }
  if (item.kind === 'card' && item.card) {
    setField(draft.fields, 'holder', item.card.holder);
    setField(draft.fields, 'expiry', formatExpiry(item.card.expMonth, item.card.expYear));
    setField(draft.secretFields, 'cvv', item.card.code);
  }
  return draft;
}

type Fingerprint = { kind: string; label: string; username: string; sites: string[]; secret: string };

function norm(value: string | undefined): string {
  return (value ?? '').trim().toLocaleLowerCase();
}

/** Keys two entries share when they should count as the same item. */
function keysFor(fp: Fingerprint): string[] {
  if (fp.kind !== 'login') return [`${fp.kind}|${fp.label}`];
  const keys = fp.sites.map((site) => `login|site|${site}|${fp.username}`);
  // Label + username only matters for entries without websites.
  keys.push(`login|label|${fp.label}|${fp.username}`);
  return keys;
}

function lookupKeys(fp: Fingerprint): string[] {
  if (fp.kind !== 'login') return [`${fp.kind}|${fp.label}`];
  return fp.sites.length > 0
    ? fp.sites.map((site) => `login|site|${site}|${fp.username}`)
    : [`login|label|${fp.label}|${fp.username}`];
}

export type ImportPlan = {
  toSave: ImportPlanItem[];
  duplicates: number;
  renamed: number;
  logins: number;
  notes: number;
  cards: number;
};

/**
 * Drops duplicates (against the vault, and within the file when the password
 * matches too), then makes labels unique with " (2)" suffixes because the
 * vault does not allow two entries with the same name.
 */
export function planImport(parsed: ParsedImport, existing: readonly SecretSummary[]): ImportPlan {
  const vaultKeys = new Set<string>();
  const takenLabels = new Set<string>();
  for (const entry of existing) {
    takenLabels.add(normalizeLabelForComparison(entry.label));
    for (const key of keysFor({
      kind: resolveEntryKind(entry),
      label: norm(entry.label),
      username: norm(entry.username),
      sites: entry.websites ?? [],
      secret: '',
    })) {
      vaultKeys.add(key);
    }
  }

  const fileKeys = new Set<string>();
  const plan: ImportPlan = { toSave: [], duplicates: 0, renamed: 0, logins: 0, notes: 0, cards: 0 };

  for (const item of parsed.items) {
    const draft = itemToDraft(item);
    const fp: Fingerprint = {
      kind: item.kind,
      label: norm(draft.label),
      username: norm(draft.username),
      sites: draft.websites ? draft.websites.split(' ') : [],
      secret: draft.secret,
    };
    const lookups = lookupKeys(fp);
    const inFileKeys = lookups.map((key) => `${key}|${fp.secret}`);
    if (lookups.some((key) => vaultKeys.has(key)) || inFileKeys.some((key) => fileKeys.has(key))) {
      plan.duplicates += 1;
      continue;
    }
    for (const key of keysFor(fp)) fileKeys.add(`${key}|${fp.secret}`);

    let label = draft.label;
    let normalized = normalizeLabelForComparison(label);
    if (takenLabels.has(normalized)) {
      let n = 2;
      while (takenLabels.has(normalizeLabelForComparison(`${draft.label} (${n})`))) n += 1;
      label = `${draft.label} (${n})`;
      normalized = normalizeLabelForComparison(label);
      plan.renamed += 1;
    }
    takenLabels.add(normalized);
    draft.label = label;

    plan.toSave.push({ draft, pinned: item.favorite });
    if (item.kind === 'login') plan.logins += 1;
    else if (item.kind === 'note') plan.notes += 1;
    else plan.cards += 1;
  }
  return plan;
}
