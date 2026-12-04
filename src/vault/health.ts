import {
  PasswordHealthReport,
  SecretSummary,
} from '../types';
import { estimatePasswordStrength } from './vaultHelpers';
import { ENTRY_TEMPLATES, resolveEntryKind } from './templates';

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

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
  const old: PasswordHealthReport['old'] = [];
  const byValue = new Map<string, string[]>();

  for (const entry of checked) {
    const value = values.get(entry.id) as string;
    const { score } = estimatePasswordStrength(value);
    if (score <= 1) {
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

  const score =
    checked.length === 0
      ? 100
      : Math.round((100 * (checked.length - problems.size)) / checked.length);

  return {
    generatedAt: new Date(nowMs).toISOString(),
    checkedCount: checked.length,
    weak,
    reused,
    old,
    withoutTotp,
    score,
  };
}
