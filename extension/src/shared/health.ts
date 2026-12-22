/**
 * Password health, port of the app's src/vault/health.ts. Runs in the worker over the
 * decrypted vault; only ids, labels and categories leave it, never a password.
 */
import { estimatePasswordStrength, isCommonPassword } from './strength';
import { parseCardExpiry, type EntryKind, type VaultEntry, type HealthIssue } from './vault';

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const CARD_EXPIRY_SOON_MS = 60 * DAY_MS;
/** Longer for IDs: renewals are slow and many countries want six months left on a passport. */
const ID_EXPIRY_SOON_MS = 180 * DAY_MS;
/** Kinds whose primary value is a password (the app's `primaryIsPassword`). */
const PASSWORD_KINDS: readonly EntryKind[] = ['login', 'wifi', 'secret'];

export type HealthReport = {
  generatedAt: string;
  checkedCount: number;
  score: number;
  common: string[];
  weak: { id: string; score: number }[];
  reused: string[][];
  /** Informational: age alone doesn't count against the score. */
  old: { id: string; changedAt: string }[];
  withoutTotp: string[];
  expiringCards: { id: string; expiry: string; expired: boolean }[];
  oldApiKeys: { id: string; changedAt: string }[];
};

/** `MM/YY` cards and `YYYY-MM-DD` IDs: the last instant they are valid, local time (app rule). */
function expiryEndMs(kind: 'card' | 'identity', raw: string): number | null {
  if (kind === 'card') {
    const card = parseCardExpiry(raw);
    return card ? new Date(Number(card.year), Number(card.month), 0, 23, 59, 59, 999).getTime() : null;
  }
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  // No "31 February" rolling over into March.
  if (month < 1 || month > 12 || day < 1 || day > new Date(year, month, 0).getDate()) return null;
  return new Date(year, month - 1, day, 23, 59, 59, 999).getTime();
}

/** Warnings the user dismissed on the phone; the browser can't dismiss or restore. */
function isDismissed(entry: VaultEntry, issue: HealthIssue): boolean {
  return entry.healthIgnored?.includes(issue) ?? false;
}

export function computeHealth(entries: readonly VaultEntry[], nowMs: number = Date.now()): HealthReport {
  const checked = entries.filter((e) => PASSWORD_KINDS.includes(e.kind) && e.secret.length > 0);
  const problems = new Set<string>();
  const weak: HealthReport['weak'] = [];
  const common: string[] = [];
  const old: HealthReport['old'] = [];
  const byValue = new Map<string, VaultEntry[]>();

  for (const entry of checked) {
    const value = entry.secret;
    const { score } = estimatePasswordStrength(value);
    if (isCommonPassword(value)) {
      if (!isDismissed(entry, 'common')) {
        common.push(entry.id);
        problems.add(entry.id);
      }
    } else if (score <= 1 && !isDismissed(entry, 'weak')) {
      weak.push({ id: entry.id, score });
      problems.add(entry.id);
    }
    const changedAt = entry.passwordChangedAt ?? entry.createdAt;
    const changedMs = Date.parse(changedAt);
    if (Number.isFinite(changedMs) && nowMs - changedMs > YEAR_MS && !isDismissed(entry, 'old')) {
      old.push({ id: entry.id, changedAt });
    }
    const group = byValue.get(value);
    if (group) group.push(entry);
    else byValue.set(value, [entry]);
  }

  const reused: string[][] = [];
  for (const group of byValue.values()) {
    if (group.length < 2) continue;
    // Dismissing one of a group leaves the others listed.
    const ids = group.filter((e) => !isDismissed(e, 'reused')).map((e) => e.id);
    if (ids.length === 0) continue;
    reused.push(ids);
    ids.forEach((id) => problems.add(id));
  }

  const withoutTotp = entries
    .filter((e) => e.kind === 'login' && e.websites.length > 0 && e.totp === null)
    .map((e) => e.id);

  const expiringCards: HealthReport['expiringCards'] = [];
  const oldApiKeys: HealthReport['oldApiKeys'] = [];
  for (const entry of entries) {
    if (entry.kind === 'card' || entry.kind === 'identity') {
      const expiry = entry.fields.find((f) => f.key === 'expiry')?.value?.trim();
      if (!expiry) continue;
      const end = expiryEndMs(entry.kind, expiry);
      if (end === null) continue;
      const expired = nowMs > end;
      const soon = entry.kind === 'identity' ? ID_EXPIRY_SOON_MS : CARD_EXPIRY_SOON_MS;
      if (expired || end - nowMs <= soon) expiringCards.push({ id: entry.id, expiry, expired });
    } else if (entry.kind === 'apiKey') {
      const changedAt = entry.passwordChangedAt ?? entry.createdAt;
      const changedMs = Date.parse(changedAt);
      if (Number.isFinite(changedMs) && nowMs - changedMs > YEAR_MS) oldApiKeys.push({ id: entry.id, changedAt });
    }
  }

  const score = checked.length === 0 ? 100 : Math.round((100 * (checked.length - problems.size)) / checked.length);
  return {
    generatedAt: new Date(nowMs).toISOString(),
    checkedCount: checked.length,
    score,
    common,
    weak,
    reused,
    old,
    withoutTotp,
    expiringCards,
    oldApiKeys,
  };
}
