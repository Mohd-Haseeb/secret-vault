import {
  PasswordHealthReport,
  SecretSummary,
} from '../types';
import { isCommonPassword } from './commonPasswords';
import { estimatePasswordStrength } from './vaultHelpers';
import { ENTRY_TEMPLATES, resolveEntryKind } from './templates';

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const CARD_EXPIRY_SOON_MS = 60 * 24 * 60 * 60 * 1000;

/** Parses `MM/YY` or `MM/YYYY` into UTC ms at the end of that month, or null if invalid. */
function parseCardExpiryEndMs(raw: string): number | null {
  const match = /^(\d{1,2})\s*[/\-]\s*(\d{2}|\d{4})$/.exec(raw.trim());
  if (!match) return null;
  const month = Number(match[1]);
  const yearNum = Number(match[2]);
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(yearNum)) {
    return null;
  }
  const year = match[2].length === 2 ? 2000 + yearNum : yearNum;
  if (year < 1970 || year > 2200) return null;
  return Date.UTC(year, month, 0, 23, 59, 59, 999);
}

/**
 * Pure health analysis. `values` maps entry id -> primary secret (decrypted,
 * in memory only). Nothing here is persisted.
 */
export function computePasswordHealth(
  entries: SecretSummary[],
  values: Map<string, string>,
  nowMs: number = Date.now(),
): PasswordHealthReport {
  const checked = entries.filter(
    (entry) =>
      ENTRY_TEMPLATES[resolveEntryKind(entry)].primaryIsPassword &&
      (values.get(entry.id) ?? '').length > 0,
  );

  const problems = new Set<string>();
  const weak: PasswordHealthReport['weak'] = [];
  const common: string[] = [];
  const old: PasswordHealthReport['old'] = [];
  const byValue = new Map<string, string[]>();

  for (const entry of checked) {
    const value = values.get(entry.id) as string;
    const { score } = estimatePasswordStrength(value);
    if (isCommonPassword(value)) {
      // Listed under "Common" only, so it isn't also counted as merely weak.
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
    .filter(
      (entry) =>
        resolveEntryKind(entry) === 'login' &&
        (entry.websites?.length ?? 0) > 0 &&
        !entry.hasTotp,
    )
    .map((entry) => entry.id);

  const expiringCards: NonNullable<PasswordHealthReport['expiringCards']> = [];
  const oldApiKeys: NonNullable<PasswordHealthReport['oldApiKeys']> = [];

  for (const entry of entries) {
    const kind = resolveEntryKind(entry);
    if (kind === 'card') {
      const rawExpiry = entry.fields?.find((f) => f.key === 'expiry')?.value?.trim();
      if (!rawExpiry) continue;
      const expiryEndMs = parseCardExpiryEndMs(rawExpiry);
      if (expiryEndMs === null) continue;
      const expired = nowMs > expiryEndMs;
      if (expired || expiryEndMs - nowMs <= CARD_EXPIRY_SOON_MS) {
        expiringCards.push({ id: entry.id, expiry: rawExpiry, expired });
      }
    } else if (kind === 'apiKey') {
      const changedAt = entry.passwordChangedAt ?? entry.createdAt;
      const changedMs = Date.parse(changedAt);
      if (Number.isFinite(changedMs) && nowMs - changedMs > YEAR_MS) {
        oldApiKeys.push({ id: entry.id, changedAt });
      }
    }
  }

  const score =
    checked.length === 0
      ? 100
      : Math.round((100 * (checked.length - problems.size)) / checked.length);

  return {
    generatedAt: new Date(nowMs).toISOString(),
    checkedCount: checked.length,
    weak,
    common,
    reused,
    old,
    withoutTotp,
    expiringCards,
    oldApiKeys,
    score,
  };
}
