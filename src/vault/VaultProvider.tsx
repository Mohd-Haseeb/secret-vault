import * as LocalAuthentication from 'expo-local-authentication';
import * as ScreenCapture from 'expo-screen-capture';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState, AppStateStatus, Platform } from 'react-native';
import {
  defaultVaultSettings,
  loadVaultSettings,
  saveVaultSettings,
} from '../storage/settingsStorage';
import { loadVaultIndex, MetadataPatch, purgeExpiredTrash } from '../storage/vaultStorage';
import {
  SecretSummary,
  StatusMessage,
  VaultGateStatus,
  VaultPasswordResult,
  VaultSettings,
} from '../types';
import { VaultActions, VaultContextValue, VaultState } from './contract';
import { createStore, shallowEqual, Store, useStoreSelector } from './store';
import { useAutoBackup } from './useAutoBackup';
import { warn } from './provider/helpers';
import { clearOpenedAttachmentsIfLoaded, clearWifiQrImagesIfLoaded } from './provider/lazyModules';
import type { VaultCore } from './provider/types';
import { useActivity } from './provider/useActivity';
import { useAttachments } from './provider/useAttachments';
import { useAutofillActions } from './provider/useAutofillActions';
import { useAutofillSync } from './provider/useAutofillSync';
import { useBackupActions } from './provider/useBackupActions';
import { useCardAutofill } from './provider/useCardAutofill';
import { useClipboard } from './provider/useClipboard';
import { useEntryActions } from './provider/useEntryActions';
import { useEraseVault } from './provider/useEraseVault';
import { useExpiryReminders } from './provider/useExpiryReminders';
import { useHealthIgnored } from './provider/useHealthIgnored';
import { useImportActions, useImportPreview } from './provider/useImportActions';
import { useIndexRecovery } from './provider/useIndexRecovery';
import { useMergeEntries } from './provider/useMergeEntries';
import { PASSKEY_RESYNC_MS, usePasskeySync } from './provider/usePasskeySync';
import { usePasswordHealth } from './provider/usePasswordHealth';
import { usePendingSaves } from './provider/usePendingSaves';
import { useRevealActions } from './provider/useRevealActions';
import { useTotpImport } from './provider/useTotpImport';
import { useUndoBuffer } from './provider/useUndoBuffer';
import { useVaultGate } from './provider/useVaultGate';
import { useWifiActions } from './provider/useWifiActions';
import { useBrowserChanges } from './provider/useBrowserChanges';

/** Both members are created once per provider, so the context value never changes. */
type VaultInternals = { store: Store<VaultState>; actions: VaultActions };

const VaultContext = createContext<VaultInternals | null>(null);

/**
 * Leaving for a settings screen the app opened itself (autofill service picker,
 * Chrome's autofill setting) doesn't lock if the user returns within this
 * window, so setup isn't interrupted. Longer trips follow the normal timeout.
 */
const SETTINGS_EXCURSION_GRACE_MS = 3 * 60 * 1000;
/** The app must actually leave within this long after opening settings for the grace to apply. */
const SETTINGS_EXCURSION_START_WINDOW_MS = 10_000;

const LOCK_TIMEOUT_MS: Record<VaultSettings['lockTimeout'], number> = {
  immediate: 0,
  '15s': 15_000,
  '30s': 30_000,
  '60s': 60_000,
};

/** How long a prompt that failed may leave the app `inactive` before it counts as left. */
const APP_STATE_SETTLE_MS = 1_000;

/** Waits until an `inactive` app is either back or really gone. */
function appStateSettled(): Promise<void> {
  if (AppState.currentState !== 'inactive') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      subscription.remove();
      resolve();
    };
    const timer = setTimeout(done, APP_STATE_SETTLE_MS);
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'inactive') done();
    });
  });
}

const LOAD_ERROR_TEXT =
  'Your vault couldn’t be read right now. Your entries are still stored on this device. Try again.';

export const VaultProvider: React.FC<React.PropsWithChildren> = ({
  children,
}) => {
  const [entries, setEntriesState] = useState<SecretSummary[]>([]);
  const [trashedEntries, setTrashedEntriesState] = useState<SecretSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [skippedEntryCount, setSkippedEntryCount] = useState(0);
  const [sessionLocked, setSessionLockedState] = useState(false);
  const [lockVersion, setLockVersion] = useState(0);
  const [settings, setSettingsState] =
    useState<VaultSettings>(defaultVaultSettings);
  const [supportsRuntimeDeviceAuth, setSupportsRuntimeDeviceAuth] =
    useState(false);
  const [statusMessage, setStatusMessage] = useState<StatusMessage | null>(
    null,
  );

  // Latest-value refs so every action can be referentially stable.
  const entriesRef = useRef<SecretSummary[]>([]);
  const trashedEntriesRef = useRef<SecretSummary[]>([]);
  const settingsRef = useRef<VaultSettings>(defaultVaultSettings);
  /** The phone has a screen lock or biometrics. */
  const deviceAuthRef = useRef(false);
  /** The vault can lock: device auth, or a vault password. */
  const supportsAuthRef = useRef(false);
  /** Set by useVaultGate below; locking cancels a waiting password prompt. */
  const cancelPasswordRequestRef = useRef<() => void>(() => undefined);
  const sessionLockedRef = useRef(false);
  const loadErrorRef = useRef<string | null>(null);
  /** When the vault was last unlocked with device auth (0 = never); reset on lock. */
  const unlockedByAuthAtRef = useRef(0);

  // Lock bookkeeping.
  const leftActiveAtRef = useRef<number | null>(null);
  const authInProgressRef = useRef(false);
  /** When the app last opened a system settings screen itself (0 = never / consumed). */
  const settingsExcursionStartedAtRef = useRef(0);
  /** True while away on such a trip (decided when the app leaves). */
  const settingsExcursionRef = useRef(false);
  const autoPromptedRef = useRef(false);
  /** Times the app was left or locked; an unlock in progress is dropped when it changes. */
  const lockCountRef = useRef(0);
  const unlockVaultRef = useRef<() => Promise<void>>(async () => undefined);
  /** Set by useAutoBackup below; data-changing actions call markBackupDirty(). */
  const markBackupDirtyRef = useRef<() => void>(() => undefined);
  const markBackupDirty = useCallback(() => markBackupDirtyRef.current(), []);
  const autoBackupAppStateRef = useRef<(next: string) => void>(() => undefined);


  const setEntries = useCallback(
    (updater: (current: SecretSummary[]) => SecretSummary[]) => {
      entriesRef.current = updater(entriesRef.current);
      setEntriesState(entriesRef.current);
    },
    [],
  );

  const setTrashedEntries = useCallback(
    (updater: (current: SecretSummary[]) => SecretSummary[]) => {
      trashedEntriesRef.current = updater(trashedEntriesRef.current);
      setTrashedEntriesState(trashedEntriesRef.current);
    },
    [],
  );

  /** Merges metadata patches (already persisted) into the in-memory list: one update. */
  const applyPatchesToState = useCallback(
    (patches: readonly MetadataPatch[]) => {
      if (patches.length === 0) return;
      const byId = new Map(patches.map(({ id, patch }) => [id, patch]));
      setEntries((list) =>
        list.map((item) => {
          const patch = byId.get(item.id);
          return patch ? { ...item, ...patch } : item;
        }),
      );
    },
    [setEntries],
  );


  // Domain hooks that lock needs (activity stamps, the undo buffer, clipboard, import preview).
  const { flushActivity, recordViewed, recordCopied } = useActivity({
    entriesRef,
    applyPatchesToState,
  });
  const undoBuffer = useUndoBuffer();
  const { undoLabel, clearPendingUndo } = undoBuffer;
  const importPreview = useImportPreview();
  const { discardImportPreview } = importPreview;
  const { copyValue, clearClipboardIfDue, clearClipboardOnLock } = useClipboard({
    settingsRef,
    setStatusMessage,
  });


  const setSessionLocked = useCallback((locked: boolean) => {
    sessionLockedRef.current = locked;
    setSessionLockedState(locked);
  }, []);


  const lock = useCallback((keepExpiringCopy: boolean) => {
    if (sessionLockedRef.current) {
      return;
    }
    void discardImportPreview();
    void flushActivity();
    void clearClipboardOnLock(keepExpiringCopy);
    cancelPasswordRequestRef.current();
    // No plaintext survives a lock: the deleted entry's values go with Undo.
    clearPendingUndo();
    autoPromptedRef.current = false;
    unlockedByAuthAtRef.current = 0;
    setSessionLocked(true);
    setLockVersion((value) => value + 1);
    // A locked vault leaves no shared Wi-Fi QR image behind.
    clearWifiQrImagesIfLoaded();
    clearOpenedAttachmentsIfLoaded();
  }, [clearClipboardOnLock, clearPendingUndo, discardImportPreview, flushActivity, setSessionLocked]);

  /** The user locked the vault. */
  const lockNow = useCallback(() => lock(false), [lock]);

  /**
   * The app was left. On iOS a copied value stays for the app it was copied for, and iOS removes
   * it at the clipboard timeout; wiping it here made it impossible to paste anywhere.
   */
  const lockOnLeaving = useCallback(() => lock(Platform.OS === 'ios'), [lock]);


  const maybeAutoPrompt = useCallback(() => {
    if (
      !sessionLockedRef.current ||
      !supportsAuthRef.current ||
      autoPromptedRef.current
    ) {
      return;
    }
    autoPromptedRef.current = true;
    void unlockVaultRef.current();
  }, []);


  /**
   * Runs a system prompt (biometrics, screen lock). The prompt itself moves AppState around, so
   * locking waits until it ends; then a real exit during the prompt follows the normal rules.
   */
  const runSystemPrompt = useCallback(
    async <T,>(prompt: () => Promise<T>, userWasPresent?: (result: T) => boolean): Promise<T> => {
      authInProgressRef.current = true;
      let present = false;
      try {
        const result = await prompt();
        present = userWasPresent ? userWasPresent(result) : true;
        return result;
      } finally {
        // iOS can report a cancelled Face ID while the app is still `inactive` behind its sheet.
        if (!present) await appStateSettled();
        authInProgressRef.current = false;
        if (present || AppState.currentState === 'active') {
          // The prompt itself moved AppState around; that is not a real exit.
          leftActiveAtRef.current = null;
        } else {
          // The prompt ended because the user left (Home during the prompt):
          // that's a real exit, so the normal lock rules apply.
          leftActiveAtRef.current ??= Date.now();
          if (LOCK_TIMEOUT_MS[settingsRef.current.lockTimeout] === 0) {
            lockOnLeaving();
          }
        }
      }
    },
    [lockOnLeaving],
  );

  /** The phone's own prompt: biometrics, or its PIN, pattern or password. */
  const authenticateDevice = useCallback(
    async (promptMessage: string) => {
      if (!deviceAuthRef.current) {
        setStatusMessage({
          tone: 'error',
          text: 'Device authentication is not available on this device. Set up a screen lock or biometrics to use this protection.',
        });
        return false;
      }

      try {
        const result = await runSystemPrompt(
          () =>
            LocalAuthentication.authenticateAsync({
              promptMessage,
              cancelLabel: 'Cancel',
              disableDeviceFallback: false,
            }),
          // Success or an explicit Cancel tap mean the user was here the whole time.
          (outcome) => outcome.success || outcome.error === 'user_cancel',
        );

        if (result.success) {
          setStatusMessage(null);
          return true;
        }

        if (
          result.error === 'user_cancel' ||
          result.error === 'app_cancel' ||
          result.error === 'system_cancel'
        ) {
          return false;
        }

        setStatusMessage({
          tone: 'error',
          text: 'Authentication failed. Check your screen lock or biometric setup and try again.',
        });
        return false;
      } catch (error) {
        console.warn('Failed to run local authentication', error);
        setStatusMessage({
          tone: 'error',
          text: 'Authentication failed. Check your screen lock or biometric setup and try again.',
        });
        return false;
      }
    },
    [runSystemPrompt],
  );

  /** Whether the vault can lock follows both the phone's lock and the vault password. */
  const refreshSupportsAuth = useCallback((gate: Pick<VaultGateStatus, 'password'>) => {
    const supports = deviceAuthRef.current || gate.password !== 'off';
    supportsAuthRef.current = supports;
    setSupportsRuntimeDeviceAuth(supports);
  }, []);

  // The optional vault password (docs/VAULT_PASSWORD.md).
  const {
    vaultGate,
    passwordRequest,
    gateRef,
    loadGate,
    authenticateBiometric,
    requestPassword,
    cancelPasswordRequest,
    checkPassword,
    answerPasswordRequest,
    setVaultPassword: storeVaultPassword,
    removeVaultPassword,
    setVaultBiometrics,
  } = useVaultGate({
    sessionLockedRef,
    deviceAuthRef,
    setStatusMessage,
    authenticateDevice,
    runSystemPrompt,
    onChange: refreshSupportsAuth,
  });
  cancelPasswordRequestRef.current = cancelPasswordRequest;

  /**
   * One check that the owner is here. With a vault password set, the phone's PIN never counts:
   * biometrics bound to the enrolled fingerprints, else the password.
   */
  const authenticateForAccess = useCallback(
    async (promptMessage: string) => {
      const { password } = gateRef.current;
      if (password === 'off') {
        return authenticateDevice(promptMessage);
      }
      if (password === 'unreadable') {
        setStatusMessage({
          tone: 'error',
          text: 'Your vault password couldn’t be read. Lock the vault and try again.',
        });
        return false;
      }
      if ((await authenticateBiometric(promptMessage)) === 'ok') {
        setStatusMessage(null);
        return true;
      }
      return requestPassword(promptMessage);
    },
    [authenticateBiometric, authenticateDevice, gateRef, requestPassword],
  );

  /** Auth when settings require it (reveal-style actions). */
  const ensureAccess = useCallback(
    async (promptMessage: string) => {
      if (!settingsRef.current.requireAuthOnReveal) {
        return true;
      }
      return authenticateForAccess(promptMessage);
    },
    [authenticateForAccess],
  );

  /** Auth whenever the device supports it, regardless of settings. */
  const ensureStrongAccess = useCallback(
    async (promptMessage: string) => {
      if (!supportsAuthRef.current) {
        return true;
      }
      return authenticateForAccess(promptMessage);
    },
    [authenticateForAccess],
  );


  /** Refuses (with a status message) while the index couldn't be read. */
  const ensureIndexLoaded = useCallback(() => {
    if (loadErrorRef.current === null) {
      return true;
    }
    setStatusMessage({
      tone: 'error',
      text: "Your vault couldn’t be read yet. Tap Retry first.",
    });
    return false;
  }, []);


  const gatePasswordOn = useCallback(() => gateRef.current.password !== 'off', [gateRef]);

  /** What every domain hook gets from the core (all members are stable). */
  const core = useMemo<VaultCore>(
    () => ({
      entriesRef,
      trashedEntriesRef,
      settingsRef,
      loadErrorRef,
      sessionLockedRef,
      supportsAuthRef,
      deviceAuthRef,
      settingsExcursionStartedAtRef,
      setEntries,
      setTrashedEntries,
      applyPatchesToState,
      setStatusMessage,
      markBackupDirty,
      authenticateForAccess,
      ensureAccess,
      ensureStrongAccess,
      ensureIndexLoaded,
      gatePasswordOn,
    }),
    [
      applyPatchesToState,
      authenticateForAccess,
      ensureAccess,
      ensureIndexLoaded,
      ensureStrongAccess,
      gatePasswordOn,
      markBackupDirty,
      setEntries,
      setTrashedEntries,
    ],
  );

  const autofillSync = useAutofillSync(core);
  const { autofill, refreshAutofillStatus, applyUsageEvents } = autofillSync;
  const { syncNativePasskeys, lastPasskeySyncAtRef } = usePasskeySync(core);
  const pendingSavesApi = usePendingSaves(core, autofillSync);
  const { pendingSaves, refreshPendingSaves } = pendingSavesApi;
  const reveal = useRevealActions(
    core,
    { recordViewed, recordCopied },
    { copyValue },
    unlockedByAuthAtRef,
  );
  const entryActions = useEntryActions(core, autofillSync, pendingSavesApi, reveal, undoBuffer);
  const { analyzePasswordHealth } = usePasswordHealth(core);
  const { mergeEntries } = useMergeEntries(core, autofillSync);
  const { exportBackup, importBackup, discardExportedBackup } = useBackupActions(core);
  const { previewImport, commitImport } = useImportActions(core, importPreview);
  const { joinWifiNetwork, shareWifiQrImage } = useWifiActions(core, reveal);
  const {
    browserChanges,
    scanBrowserChanges,
    openBrowserChangesFile,
    unlockBrowserChanges,
    replanBrowserChanges,
    applyBrowserChanges,
    discardBrowserChanges,
  } = useBrowserChanges(core, autofillSync, { isLoading, sessionLocked });
  const { addAttachment, openAttachment, removeAttachment, setRecoveryCodeUsed } =
    useAttachments(core);
  const { importTotpAccounts } = useTotpImport(core, autofillSync);
  const { setHealthIgnored } = useHealthIgnored(core);


  /** Applies an index read: the entries, or the load error (never "empty" on failure). */
  const applyIndexLoad = useCallback(
    (
      result: {
        entries: SecretSummary[];
        trashed?: SecretSummary[];
        skipped: number;
      } | null,
    ) => {
      const error = result ? null : LOAD_ERROR_TEXT;
      entriesRef.current = result?.entries ?? [];
      trashedEntriesRef.current = result?.trashed ?? [];
      loadErrorRef.current = error;
      setEntriesState(entriesRef.current);
      setTrashedEntriesState(trashedEntriesRef.current);
      setSkippedEntryCount(result?.skipped ?? 0);
      setLoadError(error);
      if (result && result.skipped > 0) {
        warn(`${result.skipped} malformed index entries are hidden`, null);
      }
    },
    [],
  );

  const readIndex = useCallback(
    () =>
      loadVaultIndex().catch((error: unknown) => {
        warn('Failed to load the vault index', error);
        return null;
      }),
    [],
  );


  // The load and AppState effects run once and call through this ref, so a hook callback
  // changing identity can never re-run the initial load or re-subscribe mid-session.
  const latest = {
    applyIndexLoad,
    applyUsageEvents,
    clearClipboardIfDue,
    flushActivity,
    loadGate,
    lockOnLeaving,
    maybeAutoPrompt,
    readIndex,
    refreshAutofillStatus,
    refreshPendingSaves,
    setSessionLocked,
    syncNativePasskeys,
  };
  const latestRef = useRef(latest);
  latestRef.current = latest;

  // Initial load.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const {
        applyIndexLoad,
        applyUsageEvents,
        loadGate,
        maybeAutoPrompt,
        readIndex,
        refreshAutofillStatus,
        refreshPendingSaves,
        setSessionLocked,
        syncNativePasskeys,
      } = latestRef.current;
      const [storedSettings, indexLoad, hasAuthHardware, enrolledLevel] =
        await Promise.all([
          loadVaultSettings(),
          readIndex(),
          LocalAuthentication.hasHardwareAsync().catch(() => false),
          LocalAuthentication.getEnrolledLevelAsync().catch(
            () => LocalAuthentication.SecurityLevel.NONE,
          ),
          loadGate(),
        ]);
      if (cancelled) {
        return;
      }

      deviceAuthRef.current =
        hasAuthHardware &&
        enrolledLevel !== LocalAuthentication.SecurityLevel.NONE;
      refreshSupportsAuth(gateRef.current);
      const supportsAuth = supportsAuthRef.current;

      settingsRef.current = storedSettings;
      setSettingsState(storedSettings);
      applyIndexLoad(indexLoad);
      // Cold start is locked whenever device auth or a vault password is available.
      setSessionLocked(supportsAuth);
      setIsLoading(false);
      if (indexLoad && (indexLoad.trashed?.length ?? 0) > 0) {
        void purgeExpiredTrash()
          .then((purged) => {
            if (cancelled || purged.length === 0) return;
            const purgedSet = new Set(purged);
            setTrashedEntries((current) =>
              current.filter((item) => !purgedSet.has(item.id)),
            );
          })
          .catch(() => undefined);
      }
      void refreshAutofillStatus();
      // Pending saves, usage events and passkeys only exist while autofill is on.
      if (storedSettings.autofillEnabled) {
        void refreshPendingSaves();
        void (async () => {
          await syncNativePasskeys();
          await applyUsageEvents();
        })();
      }

      if (
        supportsAuth &&
        AppState.currentState !== 'background' &&
        AppState.currentState !== 'inactive'
      ) {
        maybeAutoPrompt();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);


  // Lock handling based on timestamps (JS timers pause in the background).
  useEffect(() => {
    const subscription = AppState.addEventListener(
      'change',
      (nextState: AppStateStatus) => {
        const {
          applyUsageEvents,
          clearClipboardIfDue,
          flushActivity,
          lockOnLeaving,
          maybeAutoPrompt,
          refreshAutofillStatus,
          refreshPendingSaves,
          syncNativePasskeys,
        } = latestRef.current;
        if (nextState === 'background') lockCountRef.current += 1;
        if (nextState !== 'active') {
          if (authInProgressRef.current) {
            // The prompt itself can move AppState (Face ID → inactive, the PIN
            // screen → background). Remember a real trip to the background;
            // authenticateForAccess decides what it meant once the prompt ends.
            if (nextState === 'background' && leftActiveAtRef.current === null) {
              leftActiveAtRef.current = Date.now();
            }
            return;
          }
          // Before any lock below: a backup only starts while still unlocked.
          autoBackupAppStateRef.current(nextState);
          // The app may be killed in the background: write pending activity stamps now.
          void flushActivity();
          // iOS only: Control Center, a permission alert or the app switcher is in front, and the
          // user hasn't left yet. Leaving, or locking the phone, always goes on to `background`.
          // The privacy cover below hides the vault meanwhile.
          if (nextState === 'inactive') return;
          if (leftActiveAtRef.current === null) {
            leftActiveAtRef.current = Date.now();
          }
          const startedAt = settingsExcursionStartedAtRef.current;
          if (startedAt !== 0) {
            settingsExcursionStartedAtRef.current = 0;
            settingsExcursionRef.current =
              Date.now() - startedAt <= SETTINGS_EXCURSION_START_WINDOW_MS;
          }
          // A settings trip started from the app defers the lock decision
          // to the return (see SETTINGS_EXCURSION_GRACE_MS).
          if (
            !settingsExcursionRef.current &&
            LOCK_TIMEOUT_MS[settingsRef.current.lockTimeout] === 0
          ) {
            lockOnLeaving();
          }
          return;
        }

        autoBackupAppStateRef.current(nextState);
        const leftAt = leftActiveAtRef.current;
        const wasExcursion = settingsExcursionRef.current;
        leftActiveAtRef.current = null;
        settingsExcursionRef.current = false;

        if (authInProgressRef.current) {
          return;
        }

        if (leftAt !== null) {
          const timeout = LOCK_TIMEOUT_MS[settingsRef.current.lockTimeout];
          const allowed = wasExcursion
            ? Math.max(timeout, SETTINGS_EXCURSION_GRACE_MS)
            : timeout;
          if (Date.now() - leftAt >= allowed) {
            lockOnLeaving();
          }
        }

        clearClipboardIfDue();

        void refreshAutofillStatus();
        // Nothing to poll natively while autofill is off (the service captures nothing).
        if (settingsRef.current.autofillEnabled) {
          void refreshPendingSaves();
          void (async () => {
            await syncNativePasskeys();
            await applyUsageEvents();
          })();
        }
        maybeAutoPrompt();
      },
    );

    return () => {
      subscription.remove();
    };
  }, []);


  useEffect(() => {
    if (!settings.blockScreenshots) {
      void ScreenCapture.allowScreenCaptureAsync().catch(() => undefined);
      return;
    }

    void ScreenCapture.preventScreenCaptureAsync().catch((error) => {
      console.warn('Failed to enable screen capture blocking', error);
    });

    return () => {
      void ScreenCapture.allowScreenCaptureAsync().catch(() => undefined);
    };
  }, [settings.blockScreenshots]);

  // iOS: blurs the app natively while it's `inactive`, so the app switcher shows no entry
  // (PrivacyCover handles Reduce Transparency). Android's FLAG_SECURE (above) does this already.
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    void ScreenCapture.enableAppSwitcherProtectionAsync(1).catch((error) => {
      console.warn('Failed to enable the app switcher cover', error);
    });
    return () => {
      void ScreenCapture.disableAppSwitcherProtectionAsync().catch(() => undefined);
    };
  }, []);


  const completeUnlock = useCallback(() => {
    setStatusMessage(null);
    unlockedByAuthAtRef.current = Date.now();
    setSessionLocked(false);
    // The return to the foreground usually synced a moment ago; don't do it twice.
    if (
      settingsRef.current.autofillEnabled &&
      Date.now() - lastPasskeySyncAtRef.current > PASSKEY_RESYNC_MS
    ) {
      void syncNativePasskeys();
    }
  }, [lastPasskeySyncAtRef, setSessionLocked, syncNativePasskeys]);

  const unlockVault = useCallback(async () => {
    // Never opens on a read error: try again, and stay locked while it fails.
    if (gateRef.current.password === 'unreadable') {
      await loadGate();
      if ((gateRef.current.password as VaultGateStatus['password']) === 'unreadable') {
        setStatusMessage({
          tone: 'error',
          text: 'Your vault password couldn’t be read right now, so the vault stays locked. Try again.',
        });
        return;
      }
    }
    if (gateRef.current.password === 'on') {
      // The lock screen has the password field; this is only the biometric way in.
      if ((await authenticateBiometric('Unlock Secret Vault')) === 'ok') completeUnlock();
      return;
    }

    if (!supportsAuthRef.current) {
      setSessionLocked(false);
      setStatusMessage({
        tone: 'info',
        text: 'Device authentication is not available on this device, so the vault lock is acting only as a privacy screen.',
      });
      return;
    }

    if (await authenticateDevice('Unlock Secret Vault')) completeUnlock();
  }, [
    authenticateBiometric,
    authenticateDevice,
    completeUnlock,
    gateRef,
    loadGate,
    setSessionLocked,
  ]);

  const submitVaultPassword = useCallback(
    async (password: string): Promise<VaultPasswordResult> => {
      if (!sessionLockedRef.current) return answerPasswordRequest(password);
      const lockedAt = lockCountRef.current;
      const result = await checkPassword(password);
      // Leaving the app while the key was being derived must not end in an open vault.
      if (result.ok && lockedAt === lockCountRef.current && AppState.currentState !== 'background') {
        completeUnlock();
      }
      return result;
    },
    [answerPasswordRequest, checkPassword, completeUnlock],
  );
  unlockVaultRef.current = unlockVault;


  const applySettingsState = useCallback((next: VaultSettings) => {
    settingsRef.current = next;
    setSettingsState(next);
  }, []);

  const updateSettings = useCallback(
    async (patch: Partial<VaultSettings>) => {
      const previous = settingsRef.current;
      const nextSettings = { ...previous, ...patch };
      applySettingsState(nextSettings);
      try {
        await saveVaultSettings(nextSettings);
        return true;
      } catch (error) {
        warn('Failed to save settings', error);
        // Roll back only what this call changed (a later update may have landed meanwhile).
        const rolledBack = { ...settingsRef.current };
        for (const key of Object.keys(patch) as (keyof VaultSettings)[]) {
          if (rolledBack[key] === nextSettings[key]) {
            (rolledBack as Record<keyof VaultSettings, unknown>)[key] = previous[key];
          }
        }
        applySettingsState(rolledBack);
        setStatusMessage({
          tone: 'error',
          text: "Couldn’t save that setting, so it wasn’t changed. Please try again.",
        });
        return false;
      }
    },
    [applySettingsState],
  );


  const {
    retryLoad,
    recoverVaultIndex,
    scanOrphanedSecrets,
    recoverOrphanedSecrets,
  } = useIndexRecovery(
    core,
    { readIndex, applyIndexLoad },
    autofillSync,
    { syncNativePasskeys },
  );

  const {
    setAutofillEnabled,
    noteLeavingApp,
    openAutofillSettings,
    chooseOtherAutofillService,
    releaseAutofillService,
    openBrowserAutofillSettings,
  } = useAutofillActions(
    core,
    { isLoading, settings, updateSettings, applySettingsState },
    { refreshAutofillStatus },
    { syncNativePasskeys },
    pendingSavesApi,
  );
  const { setCardAutofillEnabled } = useCardAutofill(core, { isLoading, settings, updateSettings });
  const { setExpiryReminders } = useExpiryReminders(core, {
    isLoading,
    entries,
    settings,
    updateSettings,
  });

  /**
   * The iOS AutoFill extension only knows the phone's own prompt, which would get around the
   * vault password: autofill goes off with it (docs/VAULT_PASSWORD.md). False when it stayed on.
   */
  const dropIosAutofill = useCallback(async () => {
    const conflict =
      Platform.OS === 'ios' &&
      gateRef.current.password !== 'off' &&
      settingsRef.current.autofillEnabled;
    return !conflict || !(await setAutofillEnabled(false));
  }, [gateRef, setAutofillEnabled]);

  const setVaultPassword = useCallback(
    async (next: string, current?: string): Promise<VaultPasswordResult> => {
      const result = await storeVaultPassword(next, current);
      if (result.ok && !(await dropIosAutofill())) {
        return {
          ...result,
          warning:
            'Your vault password is set, but AutoFill couldn’t be turned off and still accepts your passcode. Turn it off in Settings.',
        };
      }
      return result;
    },
    [dropIosAutofill, storeVaultPassword],
  );
  // The app may have been closed between storing the password and turning autofill off.
  useEffect(() => {
    if (!isLoading) void dropIosAutofill();
  }, [dropIosAutofill, isLoading]);

  const eraseVault = useEraseVault({
    sessionLockedRef,
    gateRef,
    setStatusMessage,
    authenticateDevice,
  });
  const [pendingReviewRequest, setPendingReviewRequest] = useState(0);
  const requestPendingSaveReview = useCallback(
    () => setPendingReviewRequest((value) => value + 1),
    [],
  );
  const { getPendingSaveCount } = pendingSavesApi;

  const clearStatusMessage = useCallback(() => setStatusMessage(null), []);
  const showStatusMessage = useCallback((message: StatusMessage) => setStatusMessage(message), []);
  const copyText = copyValue;


  const autoBackupHook = useAutoBackup({
    entriesRef,
    sessionLockedRef,
    // A backup of a vault whose index couldn't be read would rotate good ones out.
    isBlocked: () => loadErrorRef.current !== null,
    settingsRef,
    isLoading,
    sessionLocked,
    autoBackupEnabled: settings.autoBackupEnabled === true,
    ensureStrongAccess,
    updateSettings,
    setStatusMessage,
    onLeaveApp: noteLeavingApp,
  });
  markBackupDirtyRef.current = autoBackupHook.markDirty;
  autoBackupAppStateRef.current = autoBackupHook.onAppStateChange;
  const autoBackup = autoBackupHook.status;
  const {
    chooseAutoBackupFolder,
    setAutoBackupPassword,
    setAutoBackupEnabled,
    runAutoBackupNow,
    checkAutoBackupPassword,
    verifyBackupFile,
  } = autoBackupHook.actions;


  const { dismissPendingSave, draftFromPendingSave, findPendingSaveMatch, applyPendingSaveToEntry } = pendingSavesApi;
  const {
    saveDraft,
    deleteSecret,
    undoDelete,
    restoreDeletedSecret,
    permanentlyDeleteSecret,
    emptyTrash,
    batchUpdateEntries,
    batchDeleteEntries,
    loadDraftForEditing,
    togglePinned,
    markEntryReviewed,
  } = entryActions;
  const {
    revealSecret,
    revealSecretBundle,
    copySecret,
    copyUsername,
    copyField,
    copySecretField,
    copyTotpCode,
    revealTotp,
    revealAllTotp,
    copyTotpValue,
    loadPasswordHistory,
    copyHistoryValue,
  } = reveal;

  const state = useMemo<VaultState>(
    () => ({
      entries,
      trashedEntries,
      isLoading,
      loadError,
      skippedEntryCount,
      sessionLocked,
      lockVersion,
      statusMessage,
      supportsRuntimeDeviceAuth,
      vaultGate,
      passwordRequest,
      settings,
      autofill,
      hasPendingUndo: undoLabel !== null,
      undoLabel,
      pendingSaves,
      pendingReviewRequest,
      autoBackup,
      browserChanges,
    }),
    [
      entries,
      trashedEntries,
      isLoading,
      loadError,
      skippedEntryCount,
      sessionLocked,
      lockVersion,
      statusMessage,
      supportsRuntimeDeviceAuth,
      vaultGate,
      passwordRequest,
      settings,
      autofill,
      undoLabel,
      pendingSaves,
      pendingReviewRequest,
      autoBackup,
      browserChanges,
    ],
  );

  // Every action is built from refs and stable callbacks, so this object is
  // created once. Listing the callbacks keeps the hooks linter honest.
  const actions = useMemo<VaultActions>(
    () => ({
      clearStatusMessage,
      showStatusMessage,
      copyText,
      markEntryReviewed,
      updateSettings,
      unlockVault,
      submitVaultPassword,
      cancelPasswordRequest,
      setVaultPassword,
      removeVaultPassword,
      setVaultBiometrics,
      eraseVault,
      lockNow,
      retryLoad,
      recoverVaultIndex,
      saveDraft,
      deleteSecret,
      undoDelete,
      restoreDeletedSecret,
      permanentlyDeleteSecret,
      emptyTrash,
      batchUpdateEntries,
      batchDeleteEntries,
      scanOrphanedSecrets,
      recoverOrphanedSecrets,
      revealSecret,
      revealSecretBundle,
      copySecret,
      copyUsername,
      copyField,
      copySecretField,
      copyTotpCode,
      revealTotp,
      revealAllTotp,
      copyTotpValue,
      loadPasswordHistory,
      copyHistoryValue,
      loadDraftForEditing,
      togglePinned,
      analyzePasswordHealth,
      setHealthIgnored,
      addAttachment,
      openAttachment,
      removeAttachment,
      setRecoveryCodeUsed,
      importTotpAccounts,
      setCardAutofillEnabled,
      setExpiryReminders,
      mergeEntries,
      exportBackup,
      importBackup,
      discardExportedBackup,
      chooseAutoBackupFolder,
      setAutoBackupPassword,
      setAutoBackupEnabled,
      runAutoBackupNow,
      checkAutoBackupPassword,
      verifyBackupFile,
      previewImport,
      commitImport,
      discardImportPreview,
      scanBrowserChanges,
      openBrowserChangesFile,
      unlockBrowserChanges,
      replanBrowserChanges,
      applyBrowserChanges,
      discardBrowserChanges,
      joinWifiNetwork,
      shareWifiQrImage,
      draftFromPendingSave,
      findPendingSaveMatch,
      applyPendingSaveToEntry,
      dismissPendingSave,
      setAutofillEnabled,
      getPendingSaveCount,
      requestPendingSaveReview,
      refreshAutofillStatus,
      openAutofillSettings,
      noteLeavingApp,
      chooseOtherAutofillService,
      releaseAutofillService,
      openBrowserAutofillSettings,
    }),
    [
      clearStatusMessage,
      showStatusMessage,
      copyText,
      markEntryReviewed,
      updateSettings,
      unlockVault,
      submitVaultPassword,
      cancelPasswordRequest,
      setVaultPassword,
      removeVaultPassword,
      setVaultBiometrics,
      eraseVault,
      lockNow,
      retryLoad,
      recoverVaultIndex,
      saveDraft,
      deleteSecret,
      undoDelete,
      restoreDeletedSecret,
      permanentlyDeleteSecret,
      emptyTrash,
      batchUpdateEntries,
      batchDeleteEntries,
      scanOrphanedSecrets,
      recoverOrphanedSecrets,
      revealSecret,
      revealSecretBundle,
      copySecret,
      copyUsername,
      copyField,
      copySecretField,
      copyTotpCode,
      revealTotp,
      revealAllTotp,
      copyTotpValue,
      loadPasswordHistory,
      copyHistoryValue,
      loadDraftForEditing,
      togglePinned,
      analyzePasswordHealth,
      setHealthIgnored,
      addAttachment,
      openAttachment,
      removeAttachment,
      setRecoveryCodeUsed,
      importTotpAccounts,
      setCardAutofillEnabled,
      setExpiryReminders,
      mergeEntries,
      exportBackup,
      importBackup,
      discardExportedBackup,
      chooseAutoBackupFolder,
      setAutoBackupPassword,
      setAutoBackupEnabled,
      runAutoBackupNow,
      checkAutoBackupPassword,
      verifyBackupFile,
      previewImport,
      commitImport,
      discardImportPreview,
      scanBrowserChanges,
      openBrowserChangesFile,
      unlockBrowserChanges,
      replanBrowserChanges,
      applyBrowserChanges,
      discardBrowserChanges,
      joinWifiNetwork,
      shareWifiQrImage,
      draftFromPendingSave,
      findPendingSaveMatch,
      applyPendingSaveToEntry,
      dismissPendingSave,
      setAutofillEnabled,
      getPendingSaveCount,
      requestPendingSaveReview,
      refreshAutofillStatus,
      openAutofillSettings,
      noteLeavingApp,
      chooseOtherAutofillService,
      releaseAutofillService,
      openBrowserAutofillSettings,
    ],
  );

  // The store is created with the first snapshot and kept in step after each
  // commit; subscribers re-render (before paint) only if their slice changed.
  const storeRef = useRef<Store<VaultState> | null>(null);
  if (storeRef.current === null) {
    storeRef.current = createStore(state);
  }
  const store = storeRef.current;
  useLayoutEffect(() => {
    store.setState(state);
  }, [state, store]);

  const internals = useMemo<VaultInternals>(() => ({ store, actions }), [actions, store]);

  return <VaultContext.Provider value={internals}>{children}</VaultContext.Provider>;
};

function useVaultInternals(): VaultInternals {
  const context = useContext(VaultContext);
  if (!context) {
    throw new Error('useVault must be used within a VaultProvider');
  }
  return context;
}

/**
 * Selects part of the vault state; the component re-renders only when that
 * part changes. Select the narrowest value you need. When the selector builds a
 * new object or array, pass `shallowEqual` as the second argument.
 */
export function useVaultState<T>(
  selector: (state: VaultState) => T,
  isEqual?: (a: T, b: T) => boolean,
): T {
  return useStoreSelector(useVaultInternals().store, selector, isEqual);
}

/** All vault actions. Stable for the provider's lifetime; never causes a re-render. */
export function useVaultActions(): VaultActions {
  return useVaultInternals().actions;
}

export { shallowEqual };

const selectAll = (state: VaultState) => state;

/**
 * State and actions together. Re-renders on every vault change, so screens use
 * `useVaultState` + `useVaultActions` instead; this stays for tests and tools.
 */
export function useVault(): VaultContextValue {
  const { store, actions } = useVaultInternals();
  const state = useStoreSelector(store, selectAll);
  return useMemo(() => ({ ...state, ...actions }), [actions, state]);
}
