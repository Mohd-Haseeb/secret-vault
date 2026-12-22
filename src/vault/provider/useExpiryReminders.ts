import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  areRemindersSupported,
  cancelReminders,
  getNotificationPermission,
  requestNotificationPermission,
  scheduleReminders,
} from '../../../modules/vault-autofill';
import type { SecretSummary, VaultSettings } from '../../types';
import { reminderTimes } from '../reminderPlan';
import { warn } from './helpers';
import type { VaultCore } from './types';

/** Edits come in bursts (import, batch delete): schedule once they settle. */
export const REMINDER_DEBOUNCE_MS = 1_000;

/** Local, value-free notifications before cards and IDs expire. */
export function useExpiryReminders(
  {
    loadErrorRef,
    settingsExcursionStartedAtRef,
    setStatusMessage,
  }: Pick<VaultCore, 'loadErrorRef' | 'settingsExcursionStartedAtRef' | 'setStatusMessage'>,
  {
    isLoading,
    entries,
    settings,
    updateSettings,
  }: {
    isLoading: boolean;
    entries: SecretSummary[];
    settings: VaultSettings;
    updateSettings: (patch: Partial<VaultSettings>) => Promise<boolean>;
  },
) {
  const on = !!settings.expiryReminders;
  const times = useMemo(
    () => (on && !isLoading ? reminderTimes(entries, Date.now()) : []),
    [entries, isLoading, on],
  );
  const key = times.join(',');
  /** What the native side was last told: a times key, or null (nothing yet / cancelled). */
  const scheduledRef = useRef<string | null>(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    // An unreadable vault is not an empty one: leave the scheduled reminders alone.
    if (isLoading || loadErrorRef.current !== null) return;
    if (!on) {
      // Once per session even if never on here: clears what a settings reset left behind.
      if (!cancelledRef.current) {
        cancelledRef.current = true;
        scheduledRef.current = null;
        void (async () => cancelReminders())().catch(() => undefined);
      }
      return;
    }
    cancelledRef.current = false;
    if (scheduledRef.current === key) return;
    const timer = setTimeout(() => {
      scheduledRef.current = key;
      void (async () => scheduleReminders(times))().catch((error: unknown) => {
        scheduledRef.current = null;
        warn('Failed to schedule reminders', error);
      });
    }, REMINDER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // `times` is read through `key`: the same times are not scheduled twice.
  }, [isLoading, key, loadErrorRef, on]);

  const setExpiryReminders = useCallback(
    async (enabled: boolean) => {
      if (!enabled) {
        if (!(await updateSettings({ expiryReminders: false }))) return true;
        return false;
      }
      if (!areRemindersSupported()) {
        setStatusMessage({ tone: 'error', text: 'Reminders aren’t available in this build.' });
        return false;
      }
      let permission = await getNotificationPermission();
      if (permission !== 'granted') {
        // The system dialog is ours: coming back from it must not lock the vault.
        settingsExcursionStartedAtRef.current = Date.now();
        permission = await requestNotificationPermission();
        settingsExcursionStartedAtRef.current = 0;
      }
      // The settings row explains and offers system settings.
      if (permission !== 'granted') return false;
      return updateSettings({ expiryReminders: true });
    },
    [setStatusMessage, settingsExcursionStartedAtRef, updateSettings],
  );

  return { setExpiryReminders };
}
