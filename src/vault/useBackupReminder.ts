import { useFocusEffect } from '@react-navigation/native';
import { useCallback, useState } from 'react';
import { getUiNumber, setUiNumber } from '../storage/uiPrefs';
import {
  passwordReminderDue,
  PASSWORD_REMINDER_SNOOZE_MS,
  reminderBaseline,
  ReminderTimes,
} from './backupReminder';
import { useVaultState } from './VaultProvider';

/**
 * "Do you still remember your backup password?": due about every 90 days.
 * Re-read on every focus (the check and "Remind me later" write timestamps
 * from other screens). Never due while locked.
 */
export function useBackupReminder(): { due: boolean; snooze: () => void; markChecked: () => void } {
  const status = useVaultState((s) => s.autoBackup);
  const locked = useVaultState((s) => s.sessionLocked);
  const [times, setTimes] = useState<ReminderTimes | null>(null);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      void (async () => {
        const [checkedAt, snoozedUntil] = await Promise.all([
          getUiNumber('backupPasswordCheckedAt'),
          getUiNumber('backupReminderSnoozedUntil'),
        ]);
        const now = Date.now();
        const base = reminderBaseline({ checkedAt, snoozedUntil }, now);
        // Backups set up before this existed: start the 90 days now.
        if (checkedAt <= 0 && status.ready && status.enabled && status.configured) {
          void setUiNumber('backupPasswordCheckedAt', base);
        }
        if (!cancelled) setTimes({ checkedAt: checkedAt > 0 || !status.ready ? checkedAt : base, snoozedUntil });
      })();
      return () => {
        cancelled = true;
      };
    }, [status.ready, status.enabled, status.configured]),
  );

  const snooze = useCallback(() => {
    const until = Date.now() + PASSWORD_REMINDER_SNOOZE_MS;
    setTimes((t) => (t ? { ...t, snoozedUntil: until } : t));
    void setUiNumber('backupReminderSnoozedUntil', until);
  }, []);

  /** The action already stored the timestamp; this updates the screen now. */
  const markChecked = useCallback(
    () => setTimes((t) => (t ? { ...t, checkedAt: Date.now() } : t)),
    [],
  );

  const due = !locked && times !== null && passwordReminderDue(status, times);
  return { due, snooze, markChecked };
}
