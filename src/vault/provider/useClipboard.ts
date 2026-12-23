import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useRef } from 'react';
import { clearSensitiveClipboard, copySensitiveText } from '../../../modules/vault-autofill';
import { getClipboardTimeoutLabel, getClipboardTimeoutMs } from '../vaultHelpers';
import type { VaultCore } from './types';

/** Copying and the clipboard auto-clear (JS timer; Android's native copy has its own backstop). */
export function useClipboard({
  settingsRef,
  setStatusMessage,
}: Pick<VaultCore, 'settingsRef' | 'setStatusMessage'>) {
  const clipboardTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const clipboardOwnedValueRef = useRef<string | null>(null);
  const clipboardDeadlineRef = useRef(0);
  const nativeClipActiveRef = useRef(false);

  const clearClipboardIfOwned = useCallback(async () => {
    const owned = clipboardOwnedValueRef.current;
    if (!owned) {
      return;
    }
    clipboardOwnedValueRef.current = null;
    if (clipboardTimeoutRef.current) {
      clearTimeout(clipboardTimeoutRef.current);
      clipboardTimeoutRef.current = null;
    }

    try {
      const currentClipboardValue = await Clipboard.getStringAsync();
      if (currentClipboardValue === owned) {
        await Clipboard.setStringAsync('');
      }
    } catch (error) {
      console.warn('Failed to clear clipboard', error);
    }
  }, []);


  const copyValue = useCallback(
    async (value: string, noun: string) => {
      const timeout = settingsRef.current.clipboardTimeout;
      const ms = getClipboardTimeoutMs(timeout);

      const copiedNatively = await copySensitiveText(value, ms);
      if (!copiedNatively) {
        nativeClipActiveRef.current = false;
        let didWrite = await Clipboard.setStringAsync(value);
        if (!didWrite) {
          const clipboardValue = await Clipboard.getStringAsync();
          didWrite = clipboardValue === value;
        }

        if (!didWrite) {
          setStatusMessage({
            tone: 'error',
            text: `Copy failed. The clipboard did not accept the ${noun.toLowerCase()}.`,
          });
          return false;
        }

        if (clipboardTimeoutRef.current) {
          clearTimeout(clipboardTimeoutRef.current);
        }
        clipboardOwnedValueRef.current = value;
        clipboardDeadlineRef.current = Date.now() + ms;
        clipboardTimeoutRef.current = setTimeout(() => {
          clipboardTimeoutRef.current = null;
          void clearClipboardIfOwned();
        }, ms);
      } else {
        // Native side owns the clear timer now.
        nativeClipActiveRef.current = true;
        if (clipboardTimeoutRef.current) {
          clearTimeout(clipboardTimeoutRef.current);
          clipboardTimeoutRef.current = null;
        }
        clipboardOwnedValueRef.current = null;
      }

      setStatusMessage({
        tone: 'success',
        text: `${noun} copied. Clipboard clears in ${getClipboardTimeoutLabel(timeout)}.`,
      });
      return true;
    },
    [clearClipboardIfOwned],
  );


  /** Returning to the foreground: a clear that came due while away runs now. */
  const clearClipboardIfDue = useCallback(() => {
    if (
      clipboardOwnedValueRef.current &&
      Date.now() >= clipboardDeadlineRef.current
    ) {
      void clearClipboardIfOwned();
    }
  }, [clearClipboardIfOwned]);

  /**
   * On lock: wipes the copied value at once. `keepExpiringCopy` leaves a native copy alone, for
   * iOS, where the system itself removes it at the timeout (`expirationDate`).
   */
  const clearClipboardOnLock = useCallback(async (keepExpiringCopy = false) => {
    await clearClipboardIfOwned();
    if (nativeClipActiveRef.current && !keepExpiringCopy) {
      nativeClipActiveRef.current = false;
      try {
        await clearSensitiveClipboard?.();
      } catch (error) {
        console.warn('Failed to clear native clipboard', error);
      }
    }
  }, [clearClipboardIfOwned]);

  useEffect(() => {
    return () => {
      if (clipboardTimeoutRef.current) {
        clearTimeout(clipboardTimeoutRef.current);
      }
    };
  }, []);

  return { copyValue, clearClipboardIfDue, clearClipboardOnLock };
}
