import { useCallback, useEffect } from 'react';
import { Platform } from 'react-native';
import {
  clearAutofillCredentials,
  disableAutofillService,
  isAutofillServiceSelected,
  isAutofillSupported,
  openAutofillServicePicker,
  openAutofillSettings as openNativeAutofillSettings,
  openBrowserAutofillSettings as openNativeBrowserAutofillSettings,
  replaceAutofillCredentials,
  setAutofillOptions,
  upsertNativePasskeys,
  type NativePasskey,
} from '../../../modules/vault-autofill';
import { loadProtectedSecretValue, loadTotpUri } from '../../storage/vaultStorage';
import { saveVaultSettings } from '../../storage/settingsStorage';
import type { VaultSettings } from '../../types';
import { BULK_READ_CONCURRENCY, mapWithConcurrency } from '../../utils/async';
import { entryToNativePasskey } from '../passkeys';
import { mirrorsToAutofill, warn } from './helpers';
import type { VaultCore } from './types';
import type { useAutofillSync } from './useAutofillSync';
import type { usePasskeySync } from './usePasskeySync';
import type { usePendingSaves } from './usePendingSaves';

/** The Autofill switch and the system-settings trips around it (service picker, Chrome). */
export function useAutofillActions(
  {
    entriesRef,
    settingsRef,
    deviceAuthRef,
    settingsExcursionStartedAtRef,
    setStatusMessage,
    authenticateForAccess,
    ensureIndexLoaded,
    gatePasswordOn,
  }: Pick<
    VaultCore,
    | 'entriesRef'
    | 'settingsRef'
    | 'deviceAuthRef'
    | 'settingsExcursionStartedAtRef'
    | 'setStatusMessage'
    | 'authenticateForAccess'
    | 'ensureIndexLoaded'
    | 'gatePasswordOn'
  >,
  {
    isLoading,
    settings,
    updateSettings,
    applySettingsState,
  }: {
    isLoading: boolean;
    settings: VaultSettings;
    updateSettings: (patch: Partial<VaultSettings>) => Promise<boolean>;
    applySettingsState: (next: VaultSettings) => void;
  },
  { refreshAutofillStatus }: Pick<ReturnType<typeof useAutofillSync>, 'refreshAutofillStatus'>,
  { syncNativePasskeys }: Pick<ReturnType<typeof usePasskeySync>, 'syncNativePasskeys'>,
  {
    pendingSaves,
    settlePendingSaves,
    getPendingSaveCount,
    discardAllPendingSaves,
  }: Pick<
    ReturnType<typeof usePendingSaves>,
    'pendingSaves' | 'settlePendingSaves' | 'getPendingSaveCount' | 'discardAllPendingSaves'
  >,
) {
  // Re-run the launch-time clear once pending saves are resolved (saved or discarded).
  const pendingCount = pendingSaves.length;

  useEffect(() => {
    if (isLoading) {
      return;
    }
    void setAutofillOptions({
      copyTotpAfterFill: settings.autofillCopyTotp,
      offerSave: settings.autofillOfferSave,
      enabled: settings.autofillEnabled,
    });
  }, [isLoading, settings.autofillCopyTotp, settings.autofillOfferSave, settings.autofillEnabled]);

  // Autofill off but copies may linger (settings reset, an earlier failed
  // wipe): make sure the native store is empty, as AGENTS.md promises.
  useEffect(() => {
    if (isLoading || settings.autofillEnabled || !isAutofillSupported()) {
      return;
    }
    // clear() also wipes native passkeys: bring any unsynced ones into the vault
    // first, and leave the native store alone when that fails.
    void (async () => {
      if (!(await syncNativePasskeys())) {
        warn('Skipped clearing the native store: passkey sync failed', null);
        return;
      }
      // Same for captured logins not in the vault yet (or waiting for review).
      if (!(await settlePendingSaves())) {
        warn('Skipped clearing the native store: saved logins are still pending', null);
        return;
      }
      await clearAutofillCredentials();
    })().catch((error) => warn('Failed to clear autofill credentials', error));
  }, [isLoading, settings.autofillEnabled, settlePendingSaves, syncNativePasskeys, pendingCount]);


  const setAutofillEnabled = useCallback(
    async (enabled: boolean, options?: { discardPending?: boolean }) => {
      if (!enabled) {
        // clear() wipes native passkeys too: store the unsynced ones in the vault first,
        // and stay on if that fails (the sites already accepted those passkeys).
        if (!(await syncNativePasskeys())) {
          setStatusMessage({
            tone: 'error',
            text: 'Could not save your new passkeys to the vault, so autofill stays on. Please try again.',
          });
          return true;
        }
        // Logins captured by the save prompt live only in the native store: apply them,
        // and stay on while any is left. The caller asks the user (Review / Turn off
        // anyway); only "Turn off anyway" (`discardPending`) deletes them.
        if (options?.discardPending && !(await discardAllPendingSaves())) {
          setStatusMessage({
            tone: 'error',
            text: 'Could not read the saved logins, so autofill stays on. Please try again.',
          });
          return true;
        }
        if (!(await settlePendingSaves())) {
          if (getPendingSaveCount() === 0) {
            setStatusMessage({
              tone: 'error',
              text: 'Could not read the saved logins, so autofill stays on. Please try again.',
            });
          }
          return true;
        }
        // Persist "off" BEFORE wiping: a failed save must never leave the setting
        // stored as on with an empty native store (nothing would re-mirror it).
        const previous = settingsRef.current;
        // Card filling goes with it: the wipe removes the cards, and turning it on again asks anew.
        const off = { ...previous, autofillEnabled: false, autofillCards: false };
        try {
          await saveVaultSettings(off);
        } catch (error) {
          warn('Failed to save the autofill setting', error);
          setStatusMessage({
            tone: 'error',
            text: 'Could not turn off autofill. Please try again.',
          });
          return true;
        }
        try {
          await clearAutofillCredentials();
        } catch (error) {
          // Saying "off" while the copies are still there would leave stale
          // passwords fillable (edits and deletes stop syncing). Stay on. If even
          // restoring "on" fails, the next launch sees "off" and clears then.
          console.warn('Failed to clear autofill credentials', error);
          await saveVaultSettings(previous).catch((restoreError: unknown) =>
            warn('Failed to restore the autofill setting', restoreError),
          );
          setStatusMessage({
            tone: 'error',
            text: 'Could not turn off autofill. Please try again.',
          });
          return true;
        }
        applySettingsState({ ...settingsRef.current, autofillEnabled: false, autofillCards: false });
        return false;
      }

      if (!deviceAuthRef.current || !isAutofillSupported()) {
        setStatusMessage({
          tone: 'error',
          text: !deviceAuthRef.current
            ? 'Autofill needs a device screen lock or biometrics. Set one up first.'
            : 'Autofill is not available on this device or build.',
        });
        return false;
      }
      // The iOS extension can't ask for the vault password, only for the phone's passcode.
      if (Platform.OS === 'ios' && gatePasswordOn()) {
        setStatusMessage({
          tone: 'error',
          text: 'AutoFill isn’t available on iPhone while a vault password is set.',
        });
        return false;
      }
      // Mirroring replaces the native store with what the vault lists.
      if (!ensureIndexLoaded()) {
        return false;
      }

      // Always authenticate: this copies every login password to the
      // autofill store.
      const didAuthenticate = await authenticateForAccess(
        'Authenticate to enable autofill',
      );
      if (!didAuthenticate) {
        return false;
      }

      let unreadable = 0;
      try {
        const loaded = await mapWithConcurrency(
          entriesRef.current.filter(mirrorsToAutofill),
          BULK_READ_CONCURRENCY,
          async (entry) => {
            let password: string | null;
            let totp: string | null;
            try {
              // Strict: count what couldn't be read instead of dropping it silently.
              [password, totp] = await Promise.all([
                loadProtectedSecretValue(entry.id, { strict: true }),
                entry.hasTotp ? loadTotpUri(entry.id, { strict: true }) : Promise.resolve(null),
              ]);
            } catch (error) {
              unreadable += 1;
              warn('Failed to read a login for autofill', error);
              return null;
            }
            if (!password) {
              return null;
            }
            return {
              id: entry.id,
              label: entry.label,
              username: entry.username ?? '',
              password,
              websites: entry.websites ?? [],
              ...(entry.appCerts ? { appCerts: entry.appCerts } : {}),
              ...(totp ? { totp } : {}),
            };
          },
        );
        const credentials = loaded.filter(
          (item): item is NonNullable<typeof item> => item !== null,
        );
        await replaceAutofillCredentials(credentials);
        // Passkeys the vault holds work in the sign-in sheet again.
        const passkeys = await mapWithConcurrency(
          entriesRef.current.filter((entry) => entry.kind === 'passkey'),
          BULK_READ_CONCURRENCY,
          async (entry) => {
            let key: string | null;
            try {
              key = await loadProtectedSecretValue(entry.id, { strict: true });
            } catch (error) {
              unreadable += 1;
              warn('Failed to read a passkey for the sign-in sheet', error);
              return null;
            }
            return key ? entryToNativePasskey(entry, key) : null;
          },
        );
        await upsertNativePasskeys(
          passkeys.filter((item): item is NativePasskey => item !== null),
        );
      } catch (error) {
        console.warn('Failed to enable autofill', error);
        setStatusMessage({
          tone: 'error',
          text: 'Could not enable autofill. Please try again.',
        });
        return false;
      }

      if (!(await updateSettings({ autofillEnabled: true }))) {
        // Stored as off, so the native copies must not stay behind (sync first:
        // clear() also wipes passkeys).
        try {
          if (await syncNativePasskeys()) await clearAutofillCredentials();
        } catch (error) {
          warn('Failed to clear autofill credentials after a failed save', error);
        }
        return false;
      }
      await refreshAutofillStatus();
      const selected = await isAutofillServiceSelected();
      const missed =
        unreadable > 0
          ? ` ${unreadable} ${unreadable === 1 ? 'entry' : 'entries'} couldn’t be read and won’t autofill.`
          : '';
      if (!selected) {
        setStatusMessage({
          tone: missed ? 'error' : 'info',
          text: `Autofill is ready. Choose Secret Vault as your autofill service in system settings.${missed}`,
        });
      } else if (missed) {
        setStatusMessage({ tone: 'error', text: `Autofill is on.${missed}` });
      }
      return true;
    },
    [
      applySettingsState,
      authenticateForAccess,
      discardAllPendingSaves,
      ensureIndexLoaded,
      gatePasswordOn,
      getPendingSaveCount,
      refreshAutofillStatus,
      settingsRef,
      setStatusMessage,
      settlePendingSaves,
      deviceAuthRef,
      syncNativePasskeys,
      updateSettings,
    ],
  );


  const noteLeavingApp = useCallback(() => {
    settingsExcursionStartedAtRef.current = Date.now();
  }, []);

  const openAutofillSettings = useCallback(async () => {
    // Going to system settings is intentional; do not lock on return.
    settingsExcursionStartedAtRef.current = Date.now();
    const opened = await openNativeAutofillSettings();
    if (!opened) {
      settingsExcursionStartedAtRef.current = 0;
    }
  }, []);

  const chooseOtherAutofillService = useCallback(async () => {
    settingsExcursionStartedAtRef.current = Date.now();
    const opened = await openAutofillServicePicker();
    if (!opened) {
      settingsExcursionStartedAtRef.current = 0;
      setStatusMessage({
        tone: 'info',
        text: 'Open Settings → Passwords & autofill on your phone to choose another service.',
      });
    }
  }, []);

  const releaseAutofillService = useCallback(async () => {
    const released = await disableAutofillService();
    await refreshAutofillStatus();
    setStatusMessage(
      released
        ? { tone: 'success', text: 'Secret Vault is no longer your autofill service.' }
        : { tone: 'error', text: 'Could not change the autofill service. Use Android settings instead.' },
    );
    return released;
  }, [refreshAutofillStatus]);

  const openBrowserAutofillSettings = useCallback(async (packageName: string) => {
    settingsExcursionStartedAtRef.current = Date.now();
    const opened = await openNativeBrowserAutofillSettings(packageName);
    if (!opened) {
      settingsExcursionStartedAtRef.current = 0;
      setStatusMessage({
        tone: 'info',
        text: 'In Chrome, open Settings → Autofill services and choose "Autofill using another service".',
      });
    }
  }, []);


  return {
    setAutofillEnabled,
    noteLeavingApp,
    openAutofillSettings,
    chooseOtherAutofillService,
    releaseAutofillService,
    openBrowserAutofillSettings,
  };
}
