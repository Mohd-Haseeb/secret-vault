import * as Haptics from 'expo-haptics';

/**
 * Light haptic feedback. Every call is fire-and-forget and never throws
 * (web, Jest and devices without a vibrator just do nothing).
 */
function run(fn: () => Promise<void> | void) {
  try {
    void Promise.resolve(fn()).catch(() => undefined);
  } catch {
    // No haptics available.
  }
}

export const haptics = {
  /** Selection changes: toggles, chips, segmented controls. */
  selection: () => run(() => Haptics.selectionAsync()),
  /** A light tap: opening a sheet, revealing a value. */
  light: () => run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  /** Completed action: copied, saved, unlocked. */
  success: () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  /** Destructive or blocked action: delete, validation error. */
  warning: () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)),
};
