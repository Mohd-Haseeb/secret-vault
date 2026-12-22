import {
  HealthIssue,
  PasswordHealthReport,
  SecretSummary,
} from '../types';
import { isCommonPassword } from './commonPasswords';
import { entryExpiryMs } from './expiry';
import { estimatePasswordStrength } from './vaultHelpers';
import { ENTRY_TEMPLATES, resolveEntryKind } from './templates';

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const CARD_EXPIRY_SOON_MS = 60 * DAY_MS;
/** Longer for IDs: renewals are slow and many countries want six months left on a passport. */
const ID_EXPIRY_SOON_MS = 180 * DAY_MS;

export type DismissedWarning = { id: string; issue: HealthIssue };

/** A report minus the warnings the user dismissed, as shown and scored. */
export type VisibleHealth = {
  common: string[];
  /** One per entry still listed, with every other entry sharing its password. */
  reused: { id: string; others: string[] }[];
  weak: PasswordHealthReport['weak'];
  old: PasswordHealthReport['old'];
  dismissed: DismissedWarning[];
  score: number;
};

/**
 * Applies each entry's `healthIgnored` to a report. Separate from the analysis so dismissing
 * and restoring take effect at once, without unlocking to read the passwords again. Age alone
 * doesn't count against the score (NIST SP 800-63B): old passwords are listed for information.
 */
export function applyDismissed(
  report: Pick<PasswordHealthReport, 'checkedCount' | 'common' | 'reused' | 'weak' | 'old'>,
  entries: readonly SecretSummary[],
): VisibleHealth {
  const ignored = new Map(
    entries.map((entry) => [entry.id, Array.isArray(entry.healthIgnored) ? entry.healthIgnored : []]),
  );
  const dismissed: DismissedWarning[] = [];
  const keep = (id: string, issue: HealthIssue) => {
    if (!ignored.get(id)?.includes(issue)) return true;
    dismissed.push({ id, issue });
    return false;
  };

  const common = (report.common ?? []).filter((id) => keep(id, 'common'));
  const reused = report.reused.flatMap((group) =>
    group
      .filter((id) => keep(id, 'reused'))
      .map((id) => ({ id, others: group.filter((other) => other !== id) })),
  );
  const weak = report.weak.filter((w) => keep(w.id, 'weak'));
  const old = report.old.filter((o) => keep(o.id, 'old'));

  const problems = new Set([...common, ...reused.map((r) => r.id), ...weak.map((w) => w.id)]);
  const score =
    report.checkedCount === 0
      ? 100
      : Math.round((100 * (report.checkedCount - problems.size)) / report.checkedCount);
  return { common, reused, weak, old, dismissed, score };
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
    } else if (score <= 1) {
      weak.push({ id: entry.id, score });
    }

    const changedAt = entry.passwordChangedAt ?? entry.createdAt;
    const changedMs = Date.parse(changedAt);
    if (Number.isFinite(changedMs) && nowMs - changedMs > YEAR_MS) {
      old.push({ id: entry.id, changedAt });
    }

    const group = byValue.get(value);
    if (group) group.push(entry.id);
    else byValue.set(value, [entry.id]);
  }

  const reused: string[][] = [];
  for (const ids of byValue.values()) {
    if (ids.length >= 2) {
      reused.push(ids);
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
    if (kind === 'card' || kind === 'identity') {
      const expiryEndMs = entryExpiryMs(entry);
      if (expiryEndMs === null) continue;
      const expired = nowMs > expiryEndMs;
      const soon = kind === 'identity' ? ID_EXPIRY_SOON_MS : CARD_EXPIRY_SOON_MS;
      if (expired || expiryEndMs - nowMs <= soon) {
        const expiry = entry.fields?.find((f) => f.key === 'expiry')?.value.trim() ?? '';
        expiringCards.push({ id: entry.id, expiry, expired });
      }
    } else if (kind === 'apiKey') {
      const changedAt = entry.passwordChangedAt ?? entry.createdAt;
      const changedMs = Date.parse(changedAt);
      if (Number.isFinite(changedMs) && nowMs - changedMs > YEAR_MS) {
        oldApiKeys.push({ id: entry.id, changedAt });
      }
    }
  }

  const { score } = applyDismissed(
    { checkedCount: checked.length, common, reused, weak, old },
    entries,
  );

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
