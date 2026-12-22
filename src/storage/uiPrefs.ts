import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Small, non-sensitive UI preferences (dismissed tips and the like). Never
 * store anything about entries or secrets here.
 */
const PREFIX = 'ui.';

/** `vaultShowsCodes`: the vault opens on the 2FA codes view (last mode chosen). */
export type UiFlag = 'autofillNudgeDismissed' | 'onboardingCompleted' | 'vaultShowsCodes';

export async function getUiFlag(name: UiFlag): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(PREFIX + name)) === '1';
  } catch {
    return false;
  }
}

export async function setUiFlag(name: UiFlag, value: boolean): Promise<void> {
  try {
    if (value) {
      await AsyncStorage.setItem(PREFIX + name, '1');
    } else {
      await AsyncStorage.removeItem(PREFIX + name);
    }
  } catch {
    // A tip that reappears is harmless.
  }
}

/**
 * `backupPasswordCheckedAt`: when the backup password was set or last confirmed.
 * `backupReminderSnoozedUntil`: "Remind me later" on the password reminder.
 * `dueBannerDismissedAt`: the "expires soon" banner was closed; only later reminders show it again.
 */
export type UiNumber =
  | 'backupNudgeSnoozedUntil'
  | 'backupPasswordCheckedAt'
  | 'backupReminderSnoozedUntil'
  | 'dueBannerDismissedAt';

/** Epoch-ms preference (0 when unset). */
export async function getUiNumber(name: UiNumber): Promise<number> {
  try {
    const value = Number(await AsyncStorage.getItem(PREFIX + name));
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

export async function setUiNumber(name: UiNumber, value: number): Promise<void> {
  try {
    await AsyncStorage.setItem(PREFIX + name, String(value));
  } catch {
    // A tip that reappears is harmless.
  }
}
