import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

const native =
  Platform.OS === 'android' || Platform.OS === 'ios'
    ? requireOptionalNativeModule<{ elapsedRealtimeMs?(): number }>('VaultAutofill')
    : null;

/**
 * Milliseconds from an arbitrary start that the date and time settings can't move. Unlike
 * `performance.now()` it keeps counting while the phone sleeps, so a 15-minute wait ends after
 * 15 minutes. Older builds without it fall back to `performance.now()`: waits then only get longer.
 */
export function monotonicMs(): number {
  return native?.elapsedRealtimeMs ? native.elapsedRealtimeMs() : performance.now();
}
