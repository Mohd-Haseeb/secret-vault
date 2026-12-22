import { isAppPackage } from '../components/entry/sites';
import { EntryField, PasswordHistoryItem, SecretSummary } from '../types';
import { MAX_HISTORY } from './vaultHelpers';
import { resolveEntryKind } from './templates';

/**
 * Duplicate logins and how to merge them. Pure: no storage, no React.
 *
 * Two logins are duplicates when they have the same username (trimmed, case-insensitive)
 * and either share a site, or have no sites at all and the same label once a trailing
 * "(imported)" is dropped. Passkeys and every other kind are never grouped.
 */

export type DuplicateGroup = {
  /** Stable key (the smallest member id). */
  key: string;
  /** Newest change first; the first one is the suggested entry to keep. */
  entries: SecretSummary[];
};

const IMPORTED_SUFFIX = /\s*\(imported(?:\s*\d*)?\)\s*$/i;

function normUsername(entry: SecretSummary): string {
  return (entry.username ?? '').trim().toLowerCase();
}

function baseLabel(entry: SecretSummary): string {
  return entry.label.replace(IMPORTED_SUFFIX, '').trim().toLowerCase();
}

/** Same rule as hostMatches in VaultProvider / the native CredentialMatcher, either direction. */
function domainsOverlap(a: string, b: string): boolean {
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

/** True when two sites are the same app, or the same domain / a subdomain of it. App ids never match domains. */
export function sitesOverlap(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  if (!x || !y) return false;
  const xApp = isAppPackage(x);
  if (xApp !== isAppPackage(y)) return false;
  return xApp ? x === y : domainsOverlap(x, y);
}

/** The newer change wins: password change, else last update. */
function changedAt(entry: SecretSummary): string {
  return entry.passwordChangedAt && entry.passwordChangedAt > entry.updatedAt
    ? entry.passwordChangedAt
    : entry.updatedAt;
}

type Normalised = { domains: string[]; apps: string[] };

/** Trimmed, lowercased sites, split once into domains and app ids. Empty values are dropped. */
function normaliseSites(entry: SecretSummary): Normalised {
  const domains: string[] = [];
  const apps: string[] = [];
  for (const raw of entry.websites ?? []) {
    const site = raw.trim().toLowerCase();
    if (!site) continue;
    (isAppPackage(site) ? apps : domains).push(site);
  }
  return { domains, apps };
}

/**
 * Groups of two or more duplicate logins, largest first.
 *
 * Linear in the number of sites per username bucket: sites are normalised once, and entries
 * are unioned through Maps keyed by app id, by domain, and by every dot-suffix of a domain
 * (domain overlap means equal, or one is a subdomain of the other).
 */
export function findDuplicateGroups(entries: readonly SecretSummary[]): DuplicateGroup[] {
  const logins = entries.filter((entry) => entry.kind !== 'passkey' && resolveEntryKind(entry) === 'login');
  const buckets = new Map<string, SecretSummary[]>();
  for (const entry of logins) {
    const user = normUsername(entry);
    if (!user) continue;
    const bucket = buckets.get(user);
    if (bucket) bucket.push(entry);
    else buckets.set(user, [entry]);
  }
  const groups: DuplicateGroup[] = [];
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;
    const parent = bucket.map((_, i) => i);
    const find = (i: number): number => {
      let node = i;
      while (parent[node] !== node) {
        parent[node] = parent[parent[node]];
        node = parent[node];
      }
      return node;
    };
    const union = (a: number, b: number) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    };
    const apps = new Map<string, number>();
    /** domain -> first entry holding exactly that domain (all such entries are already unioned). */
    const exact = new Map<string, number>();
    /** suffix (incl. the domain itself) -> entries holding a domain at or below it. */
    const below = new Map<string, number[]>();
    const labels = new Map<string, number>();
    bucket.forEach((entry, i) => {
      if ((entry.websites ?? []).length === 0) {
        const label = baseLabel(entry);
        if (!label) return;
        const other = labels.get(label);
        if (other === undefined) labels.set(label, i);
        else union(i, other);
        return;
      }
      const { domains, apps: appIds } = normaliseSites(entry);
      for (const app of appIds) {
        const other = apps.get(app);
        if (other === undefined) apps.set(app, i);
        else union(i, other);
      }
      for (const domain of domains) {
        const under = below.get(domain);
        if (under) {
          for (const j of under) union(i, j);
          under.length = 1; // all now one set; keep one representative
          under[0] = find(i);
        }
        // Walk the suffixes: "a.b.com" -> "a.b.com", "b.com", "com".
        let suffix = domain;
        for (;;) {
          const parentDomain = exact.get(suffix);
          if (parentDomain !== undefined) union(i, parentDomain);
          const list = below.get(suffix);
          if (!list) below.set(suffix, [i]);
          else if (suffix !== domain) list.push(i);
          const dot = suffix.indexOf('.');
          if (dot < 0) break;
          suffix = suffix.slice(dot + 1);
        }
        if (!exact.has(domain)) exact.set(domain, i);
      }
    });
    const byRoot = new Map<number, SecretSummary[]>();
    bucket.forEach((entry, i) => {
      const root = find(i);
      const list = byRoot.get(root);
      if (list) list.push(entry);
      else byRoot.set(root, [entry]);
    });
    for (const members of byRoot.values()) {
      if (members.length < 2) continue;
      members.sort((a, b) => (changedAt(a) < changedAt(b) ? 1 : changedAt(a) > changedAt(b) ? -1 : 0));
      groups.push({ key: members.map((m) => m.id).sort()[0], entries: members });
    }
  }
  return groups.sort((a, b) => b.entries.length - a.entries.length || (a.key < b.key ? -1 : 1));
}

// ---- merge --------------------------------------------------------------------

/** Everything about one login, read strictly. */
export type LoginBundle = {
  summary: SecretSummary;
  secret: string;
  secretFields: EntryField[];
  totp: string | null;
  history: PasswordHistoryItem[];
};

export type MergedLogin = {
  summary: SecretSummary;
  secret: string;
  secretFields: EntryField[];
  totp: string | null;
  history: PasswordHistoryItem[];
  /** Previous passwords that did not fit in the history (MAX_HISTORY). */
  droppedPasswords: number;
};

function unionStrings(lists: ReadonlyArray<readonly string[] | undefined>, fold = false): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const value of list ?? []) {
      const key = fold ? value.toLowerCase() : value;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(value);
      }
    }
  }
  return out;
}

function mergeNotes(keep: string | undefined, others: Array<string | undefined>): string | undefined {
  const parts: string[] = [];
  for (const note of [keep, ...others]) {
    const text = note?.trim();
    if (text && !parts.some((part) => part.includes(text))) parts.push(text);
  }
  return parts.length > 0 ? parts.join('\n\n') : undefined;
}

/**
 * Merges `others` into `keep`. The kept password stays; other different passwords go into the
 * history (newest first, deduped, capped at MAX_HISTORY). Sites, tags and verified apps are
 * unioned, notes appended, the kept 2FA secret wins (else one from the others), pinned if any
 * was, folder of the kept one (else the first other that has one).
 */
export function mergeLogins(keep: LoginBundle, others: readonly LoginBundle[], now: string): MergedLogin {
  // Newest first, so "first other that has X" prefers recent entries.
  const ordered = [...others].sort((a, b) => (changedAt(a.summary) < changedAt(b.summary) ? 1 : -1));
  const all = [keep, ...ordered];

  let secret = keep.secret;
  let passwordChangedAt = keep.summary.passwordChangedAt;
  let adoptedPassword = false;
  if (!secret) {
    const donor = ordered.find((other) => other.secret);
    if (donor) {
      secret = donor.secret;
      passwordChangedAt = donor.summary.passwordChangedAt;
      adoptedPassword = true;
    }
  }

  // Candidate previous passwords: kept history, then each other's password and history.
  const candidates: PasswordHistoryItem[] = [...keep.history];
  for (const other of ordered) {
    if (other.secret) {
      candidates.push({
        value: other.secret,
        // Live passwords outrank every stored old one, so the cap drops stale history instead.
        replacedAt: now,
      });
    }
    candidates.push(...other.history);
  }
  const seen = new Set<string>([secret]);
  const unique: PasswordHistoryItem[] = [];
  for (const item of candidates) {
    if (!item.value || seen.has(item.value)) continue;
    seen.add(item.value);
    unique.push(item);
  }
  // Array.sort is stable: live passwords (replacedAt = now) keep newest-other-first order.
  unique.sort((a, b) => (a.replacedAt < b.replacedAt ? 1 : a.replacedAt > b.replacedAt ? -1 : 0));
  const history = unique.slice(0, MAX_HISTORY);

  const totp = keep.totp ?? ordered.find((other) => other.totp)?.totp ?? null;

  const fieldMap = new Map<string, EntryField>();
  for (const bundle of all) {
    for (const field of bundle.secretFields) if (!fieldMap.has(field.key)) fieldMap.set(field.key, field);
  }
  const secretFields = [...fieldMap.values()];
  const plainFields = new Map<string, EntryField>();
  for (const bundle of all) {
    for (const field of bundle.summary.fields ?? []) if (!plainFields.has(field.key)) plainFields.set(field.key, field);
  }

  const appCerts: Record<string, string[]> = {};
  for (const bundle of all) {
    for (const [pkg, hashes] of Object.entries(bundle.summary.appCerts ?? {})) {
      appCerts[pkg] = unionStrings([appCerts[pkg], hashes]);
    }
  }
  const websites = unionStrings(all.map((b) => b.summary.websites), true);
  const notes = mergeNotes(keep.summary.notes, ordered.map((o) => o.summary.notes));
  const k = keep.summary;
  const stillCodeOnly = !!k.codeOnly && !secret && !!totp;

  const summary: SecretSummary = {
    ...k,
    notes,
    tags: unionStrings(all.map((b) => b.summary.tags), true),
    collection: k.collection || ordered.find((o) => o.summary.collection)?.summary.collection,
    pinned: all.some((b) => b.summary.pinned),
    updatedAt: now,
    websites: websites.length > 0 ? websites : undefined,
    appCerts: Object.keys(appCerts).length > 0 ? appCerts : undefined,
    fields: plainFields.size > 0 ? [...plainFields.values()] : k.fields,
    secretFieldKeys: secretFields.length > 0 ? secretFields.map((f) => f.key) : undefined,
    hasTotp: !!totp,
    codeOnly: stillCodeOnly || undefined,
    passwordChangedAt: adoptedPassword ? (passwordChangedAt ?? now) : passwordChangedAt,
    historyCount: history.length,
    // Dismissed health warnings were about the password the kept entry had.
    healthIgnored: adoptedPassword ? undefined : k.healthIgnored,
  };
  return {
    summary,
    secret,
    secretFields,
    totp,
    history,
    droppedPasswords: Math.max(0, unique.length - history.length),
  };
}
