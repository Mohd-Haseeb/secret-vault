import { useCallback, useRef } from 'react';
import { Alert } from 'react-native';
import { useVaultState } from '../../vault/VaultProvider';

type ConfirmAction = { text: string; destructive?: boolean; onPress: () => void };

type ConfirmOptions = {
  title: string;
  message?: string;
  cancelText?: string;
} & (
  | {
      confirmText: string;
      destructive?: boolean;
      onConfirm: () => void;
      actions?: undefined;
    }
  | {
      /** Several choices (plus Cancel), each a no-op if the vault locked meanwhile. */
      actions: ConfirmAction[];
      confirmText?: undefined;
      destructive?: undefined;
      onConfirm?: undefined;
    }
);

/**
 * Wraps `Alert.alert` for confirmations. A native Alert can't be dismissed by
 * the app, so it can stay open above the lock overlay; if the vault locked
 * after the dialog opened, pressing confirm does nothing.
 *
 * Use `useConfirm()` for every destructive confirmation (delete, discard,
 * merge, turn off) instead of calling `Alert.alert` directly.
 */
export function useConfirm(): (options: ConfirmOptions) => void {
  const lockVersion = useVaultState((s) => s.lockVersion);
  const sessionLocked = useVaultState((s) => s.sessionLocked);
  const latest = useRef({ lockVersion, sessionLocked });
  latest.current = { lockVersion, sessionLocked };
  return useCallback((options) => {
    const { title, message, cancelText = 'Cancel' } = options;
    const openedAt = latest.current.lockVersion;
    const choices: ConfirmAction[] = options.actions
      ? options.actions
      : [{ text: options.confirmText, destructive: options.destructive, onPress: options.onConfirm }];
    Alert.alert(title, message, [
      { text: cancelText, style: 'cancel' },
      ...choices.map((choice) => ({
        text: choice.text,
        style: choice.destructive ? ('destructive' as const) : ('default' as const),
        onPress: () => {
          if (latest.current.sessionLocked || latest.current.lockVersion !== openedAt) return;
          choice.onPress();
        },
      })),
    ]);
  }, []);
}
