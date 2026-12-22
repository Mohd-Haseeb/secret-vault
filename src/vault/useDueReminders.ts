import { useFocusEffect } from '@react-navigation/native';
import { useCallback, useMemo, useState } from 'react';
import { getUiNumber, setUiNumber } from '../storage/uiPrefs';
import type { SecretSummary } from '../types';
import { dueEntries } from './reminderPlan';
import { useVaultState } from './VaultProvider';

const NONE: SecretSummary[] = [];

/**
 * What a reminder notification was about (it never says): entries that became due since the
 * banner was last dismissed. Empty while locked, and unless reminders are on.
 */
export function useDueReminders(): { due: SecretSummary[]; dismiss: () => void } {
  const on = useVaultState((s) => !!s.settings.expiryReminders);
  const locked = useVaultState((s) => s.sessionLocked || s.isLoading);
  const entries = useVaultState((s) => s.entries);
  /** null until read. */
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      void getUiNumber('dueBannerDismissedAt').then((at) => {
        if (!cancelled) setDismissedAt(at);
      });
      return () => {
        cancelled = true;
      };
    }, []),
  );

  const due = useMemo(
    () => (on && !locked && dismissedAt !== null ? dueEntries(entries, Date.now(), dismissedAt) : NONE),
    [dismissedAt, entries, locked, on],
  );
  const dismiss = useCallback(() => {
    const now = Date.now();
    setDismissedAt(now);
    void setUiNumber('dueBannerDismissedAt', now);
  }, []);
  return { due, dismiss };
}
