/**
 * Password health, port of the app's src/vault/health.ts. Runs in the worker over the
 * decrypted vault; only ids, labels and categories leave it, never a password.
 */
import { estimatePasswordStrength, isCommonPassword } from './strength';
import type { EntryKind, VaultEntry } from './vault';

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const CARD_EXPIRY_SOON_MS = 60 * 24 * 60 * 60 * 1000;
/** Kinds whose primary value is a password (the app's `primaryIsPassword`). */
const PASSWORD_KINDS: readonly EntryKind[] = ['login', 'wifi', 'secret'];

export type HealthReport = {
  generatedAt: string;
  checkedCount: number;
  score: number;
  common: string[];
  weak: { id: string; score: number }[];
  reused: string[][];
  old: { id: string; changedAt: string }[];
  withoutTotp: string[];
  expiringCards: { id: string; expiry: string; expired: boolean }[];
  oldApiKeys: { id: string; changedAt: string }[];
};

function parseCardExpiryEndMs(raw: string): number | null {
  const match = /^(\d{1,2})\s*[/-]\s*(\d{2}|\d{4})$/.exec(raw.trim());
  if (!match) return null;
  const month = Number(match[1]);
  const yearNum = Number(match[2]);
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(yearNum)) return null;
  const year = (match[2] ?? '').length === 2 ? 2000 + yearNum : yearNum;
  if (year < 1970 || year > 2200) return null;
  return Date.UTC(year, month, 0, 23, 59, 59, 999);
}

export function computeHealth(entries: readonly VaultEntry[], nowMs: number = Date.now()): HealthReport {
  const checked = entries.filter((e) => PASSWORD_KINDS.includes(e.kind) && e.secret.length > 0);
  const problems = new Set<string>();
  const weak: HealthReport['weak'] = [];
  const common: string[] = [];
  const old: HealthReport['old'] = [];
  const byValue = new Map<string, string[]>();

  for (const entry of checked) {
    const value = entry.secret;
    const { score } = estimatePasswordStrength(value);
    if (isCommonPassword(value)) {
      common.push(entry.id);
      problems.add(entry.id);
    } else if (score <= 1) {
      weak.push({ id: entry.id, score });
      problems.add(entry.id);
    }
    const changedAt = entry.passwordChangedAt ?? entry.createdAt;
    const changedMs = Date.parse(changedAt);
    if (Number.isFinite(changedMs) && nowMs - changedMs > YEAR_MS) {
      old.push({ id: entry.id, changedAt });
      problems.add(entry.id);
    }
    const group = byValue.get(value);
    if (group) group.push(entry.id);
    else byValue.set(value, [entry.id]);
  }

  const reused: string[][] = [];
  for (const ids of byValue.values()) {
    if (ids.length >= 2) {
      reused.push(ids);
      ids.forEach((id) => problems.add(id));
    }
  }

  const withoutTotp = entries
    .filter((e) => e.kind === 'login' && e.websites.length > 0 && e.totp === null)
    .map((e) => e.id);

  const expiringCards: HealthReport['expiringCards'] = [];
  const oldApiKeys: HealthReport['oldApiKeys'] = [];
  for (const entry of entries) {
    if (entry.kind === 'card') {
      const rawExpiry = entry.fields.find((f) => f.key === 'expiry')?.value?.trim();
      if (!rawExpiry) continue;
      const end = parseCardExpiryEndMs(rawExpiry);
      if (end === null) continue;
      const expired = nowMs > end;
      if (expired || end - nowMs <= CARD_EXPIRY_SOON_MS) expiringCards.push({ id: entry.id, expiry: rawExpiry, expired });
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
