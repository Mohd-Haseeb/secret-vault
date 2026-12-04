import * as Clipboard from 'expo-clipboard';
import Constants from 'expo-constants';
import * as LocalAuthentication from 'expo-local-authentication';
import * as ScreenCapture from 'expo-screen-capture';
import * as Sharing from 'expo-sharing';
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
import { AccessibilityInfo, AppState, AppStateStatus, Platform } from 'react-native';
import {
  addWifiNetwork,
  clearAutofillCredentials,
  consumeAutofillUsageEvents,
  consumeVerifiedAppEvents,
  copySensitiveText,
  discardPendingSave,
  getPendingSaves,
  getUnsyncedPasskeys,
  markPasskeysSynced,
  removeNativePasskey,
  upsertNativePasskeys,
  type NativePasskey,
  isAutofillServiceSelected,
  isAutofillSupported,
  disableAutofillService,
  getBrowserAutofillModes,
  openAutofillServicePicker,
  upsertAutofillCredentials,
  openAutofillSettings as openNativeAutofillSettings,
  openBrowserAutofillSettings as openNativeBrowserAutofillSettings,
  removeAutofillCredential,
  replaceAutofillCredentials,
  setAutofillOptions,
  upsertAutofillCredential,
} from '../../modules/vault-autofill';
import type * as BackupModule from '../backup';
import type * as ImportModule from '../import';
import type * as WifiShareModule from '../utils/wifiShare';
import type * as WifiShareCleanupModule from '../utils/wifiShareCleanup';
import {
  defaultVaultSettings,
  loadVaultSettings,
  saveVaultSettings,
} from '../storage/settingsStorage';
import {
  deleteSecretEntry,
  loadPasswordHistory as loadStoredHistory,
  loadProtectedSecretValue,
  loadSecretFields,
  loadTotpUri,
  loadVaultIndex,
  MetadataPatch,
  patchSecretMetadata,
  saveSecretEntries,
  saveSecretEntry,
} from '../storage/vaultStorage';
import {
  addPasskeyTombstone,
  loadPasskeyTombstones,
  removePasskeyTombstones,
} from '../storage/passkeyTombstones';
import {
  AutofillStatus,
  BackupImportResult,
  EntryField,
  PasswordHistoryItem,
  PendingSave,
  SecretBundle,
  SecretDraft,
  SecretSummary,
  StatusMessage,
  TotpParams,
  VaultSettings,
} from '../types';
import { BULK_READ_CONCURRENCY, mapWithConcurrency } from '../utils/async';
import { VaultActions, VaultContextValue, VaultState } from './contract';
import { createStore, shallowEqual, Store, useStoreSelector } from './store';
import { useAutoBackup } from './useAutoBackup';
import { readEntriesForBackup } from './backupRead';
import { computePasswordHealth } from './health';
import {
  entryToNativePasskey,
  passkeyCredentialId,
  passkeyNativeId,
  passkeyToEntry,
  planPasskeySync,
} from './passkeys';
import { ENTRY_TEMPLATES, resolveEntryKind } from './templates';
import {
  createEmptyDraft,
  createSecretEntry,
  generateTotp,
  getClipboardTimeoutLabel,
  getClipboardTimeoutMs,
  isCodeOnlyDraft,
  isLoginEntry,
  isOpenWifi,
  wifiDetails,
  MAX_HISTORY,
  normalizeLabelForComparison,
  normalizeWebsites,
  parseTotp,
  toSecretSummary,
} from './vaultHelpers';
import { verifiedAppPatches } from './appCerts';

let importModule: typeof ImportModule | null = null;
/** The importers (CSV parser, format mappers) load on the first import. */
function loadImportModule(): typeof ImportModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  importModule ??= require('../import') as typeof ImportModule;
  return importModule;
}

let backupModule: typeof BackupModule | null = null;
/** The backup code (PBKDF2, file I/O) loads on first export/import, not at startup. */
function loadBackupModule(): typeof BackupModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  backupModule ??= require('../backup') as typeof BackupModule;
  return backupModule;
}

let wifiShareModule: typeof WifiShareModule | null = null;

/** Loaded on first use: the PNG encoder and file APIs aren't needed at startup. */
function loadWifiShareModule(): typeof WifiShareModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  wifiShareModule ??= require('../utils/wifiShare') as typeof WifiShareModule;
  return wifiShareModule;
}

/** Only the cleanup (no QR encoder): runs at launch. */
function loadWifiShareCleanupModule(): typeof WifiShareCleanupModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('../utils/wifiShareCleanup') as typeof WifiShareCleanupModule;
}

/** Shared Wi-Fi QR images are removed this long after the share sheet returns. */
const WIFI_SHARE_CLEANUP_MS = 10 * 60 * 1000;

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

/**
 * Logins copied to the native autofill store. Android keeps code-only logins
 * (2FA fills; the native side never offers their empty password); the iOS
 * extension only fills passwords, so it doesn't get them.
 */
function mirrorsToAutofill(entry: SecretSummary): boolean {
  return isLoginEntry(entry) && !(Platform.OS === 'ios' && entry.codeOnly);
}

/** Undo window after a delete; longer with a screen reader (WCAG 2.2.1 timing). */
const UNDO_WINDOW_MS = 8_000;
const UNDO_WINDOW_SCREEN_READER_MS = 20_000;

/** "Last viewed / copied" stamps are written in one batch after this much quiet. */
const ACTIVITY_FLUSH_MS = 2_000;

/**
 * The Codes view opened right after a device-auth unlock doesn't prompt a second
 * time in a row. Only `revealAllTotp` uses this; every other reveal still asks.
 */
const CODES_AFTER_UNLOCK_MS = 15_000;

/** An unlock right after a passkey sync (e.g. the foreground one) doesn't sync again. */
const PASSKEY_RESYNC_MS = 5_000;

const LOAD_ERROR_TEXT =
  "Your vault couldn't be read right now. Your entries are still stored on this device. Try again.";

type PendingUndo = SecretSummary & {
  secret: string;
  secretFields: EntryField[];
  totp: string | null;
  history: PasswordHistoryItem[];
};

function warn(message: string, error: unknown) {
  console.warn(message, error);
}

/** Same rule as the native CredentialMatcher: host == w || host endsWith "."+w. */
function hostMatches(host: string, site: string): boolean {
  return host === site || host.endsWith(`.${site}`);
}

export const VaultProvider: React.FC<React.PropsWithChildren> = ({
  children,
}) => {
  /** Label of the entry Undo would restore; its values live only in pendingUndoRef. */
  const [undoLabel, setUndoLabel] = useState<string | null>(null);
  const [entries, setEntriesState] = useState<SecretSummary[]>([]);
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
  const [pendingSaves, setPendingSaves] = useState<PendingSave[]>([]);
  const [autofill, setAutofill] = useState<AutofillStatus>({
    supported: false,
    serviceSelected: false,
    browsers: [],
  });

  // Latest-value refs so every action can be referentially stable.
  const entriesRef = useRef<SecretSummary[]>([]);
  const settingsRef = useRef<VaultSettings>(defaultVaultSettings);
  const supportsAuthRef = useRef(false);
  const sessionLockedRef = useRef(false);
  /** Secret values of the last deleted entry (Undo). Cleared on lock and after the window. */
  const pendingUndoRef = useRef<PendingUndo | null>(null);
  /** Metadata only: passwords stay in the native store until accepted. */
  const pendingSavesRef = useRef<PendingSave[]>([]);
  const loadErrorRef = useRef<string | null>(null);
  /** Unwritten lastViewedAt / lastCopiedAt stamps by entry id (flushed in one index write). */
  /** When the vault was last unlocked with device auth (0 = never); reset on lock. */
  const unlockedByAuthAtRef = useRef(0);
  const pendingActivityRef = useRef(new Map<string, Partial<SecretSummary>>());
  const activityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** When the last successful native -> vault passkey sync finished. */
  const lastPasskeySyncAtRef = useRef(0);

  const clipboardTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const clipboardOwnedValueRef = useRef<string | null>(null);
  const clipboardDeadlineRef = useRef(0);
  const undoTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** A save is being written; a second tap on Save is ignored (no duplicates). */
  const saveInFlightRef = useRef(false);
  const undoInFlightRef = useRef(false);

  // Lock bookkeeping.
  const leftActiveAtRef = useRef<number | null>(null);
  const authInProgressRef = useRef(false);
  /** When the app last opened a system settings screen itself (0 = never / consumed). */
  const settingsExcursionStartedAtRef = useRef(0);
  /** True while away on such a trip (decided when the app leaves). */
  const settingsExcursionRef = useRef(false);
  const wifiShareCleanupRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoPromptedRef = useRef(false);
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

  /**
   * Writes the batched "last viewed / copied" stamps with one index write (the
   * index is one encrypted blob, so writing it per reveal or copy is costly).
   * Runs after ACTIVITY_FLUSH_MS of quiet, on going to the background and
   * before locking. Never throws.
   */
  const flushActivity = useCallback(async () => {
    if (activityTimerRef.current) {
      clearTimeout(activityTimerRef.current);
      activityTimerRef.current = null;
    }
    const pending = pendingActivityRef.current;
    if (pending.size === 0) return;
    const known = new Set(entriesRef.current.map((entry) => entry.id));
    const patches: MetadataPatch[] = [];
    for (const [id, patch] of pending) {
      if (known.has(id)) patches.push({ id, patch });
    }
    pending.clear();
    if (patches.length === 0) return;
    try {
      // State already shows these stamps (recordActivity); only the write was deferred.
      await patchSecretMetadata(patches);
    } catch (error) {
      warn('Failed to record entry activity', error);
    }
  }, []);

  /**
   * Records a metadata-only activity stamp (no updatedAt bump, no reorder): shown
   * at once, written to storage in the next batch.
   */
  const recordActivity = useCallback(
    (id: string, patch: Partial<SecretSummary>) => {
      applyPatchesToState([{ id, patch }]);
      const pending = pendingActivityRef.current;
      pending.set(id, { ...pending.get(id), ...patch });
      if (activityTimerRef.current) clearTimeout(activityTimerRef.current);
      activityTimerRef.current = setTimeout(() => {
        activityTimerRef.current = null;
        void flushActivity();
      }, ACTIVITY_FLUSH_MS);
    },
    [applyPatchesToState, flushActivity],
  );

  /** Drops the undo buffer (the deleted entry's secret, fields, 2FA and history). */
  const clearPendingUndo = useCallback(() => {
    if (undoTimeoutRef.current) {
      clearTimeout(undoTimeoutRef.current);
      undoTimeoutRef.current = null;
    }
    pendingUndoRef.current = null;
    setUndoLabel(null);
  }, []);

  const setSessionLocked = useCallback((locked: boolean) => {
    sessionLockedRef.current = locked;
    setSessionLockedState(locked);
  }, []);

  /** Parsed import file (plaintext passwords). Only ever lives here, never in screen state. */
  const pendingImportRef = useRef<{
    /** null while the user still has to choose the source of an unrecognised file. */
    parsed: ImportModule.ParsedImport | null;
    uri: string;
  } | null>(null);

  const discardImportPreview = useCallback(async () => {
    const pending = pendingImportRef.current;
    pendingImportRef.current = null;
    if (pending && backupModule) {
      // The picker's cache copy of the plaintext export; the original is the user's to delete.
      await backupModule.deleteBackupFile(pending.uri);
    }
  }, []);

  const lockNow = useCallback(() => {
    if (sessionLockedRef.current) {
      return;
    }
    void discardImportPreview();
    void flushActivity();
    // No plaintext survives a lock: the deleted entry's values go with Undo.
    clearPendingUndo();
    autoPromptedRef.current = false;
    unlockedByAuthAtRef.current = 0;
    setSessionLocked(true);
    setLockVersion((value) => value + 1);
    // A locked vault leaves no shared Wi-Fi QR image behind.
    if (wifiShareModule) void wifiShareModule.clearWifiQrImages();
  }, [clearPendingUndo, discardImportPreview, flushActivity, setSessionLocked]);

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

  const refreshAutofillStatus = useCallback(async () => {
    const supported = isAutofillSupported();
    const serviceSelected = supported
      ? await isAutofillServiceSelected()
      : false;
    const browsers = supported ? (await getBrowserAutofillModes()) ?? [] : [];
    setAutofill((current) =>
      current.supported === supported &&
      current.serviceSelected === serviceSelected &&
      JSON.stringify(current.browsers) === JSON.stringify(browsers)
        ? current
        : { supported, serviceSelected, browsers },
    );
  }, []);

  const refreshPendingSavesRef = useRef<() => Promise<void>>(async () => undefined);

  // "Remember this app?" accepted in the native autofill dialog: bind the app's signing
  // certificate into the entry's metadata (one batched write).
  const applyVerifiedAppEvents = useCallback(async () => {
    try {
      const events = (await consumeVerifiedAppEvents()) ?? [];
      const patches = verifiedAppPatches(entriesRef.current, events);
      if (patches.length === 0) {
        return;
      }
      await patchSecretMetadata(patches);
      applyPatchesToState(patches);
      markBackupDirty();
    } catch (error) {
      warn('Failed to record verified apps', error);
    }
  }, [applyPatchesToState, markBackupDirty]);

  const applyUsageEvents = useCallback(async () => {
    await applyVerifiedAppEvents();
    const events = (await consumeAutofillUsageEvents()) ?? [];
    if (events.length === 0) {
      return;
    }
    const latest = new Map<string, number>();
    for (const event of events) {
      latest.set(event.id, Math.max(latest.get(event.id) ?? 0, event.at));
    }
    // One lookup table instead of a scan of the vault per event. Passkey events
    // carry the native passkey id, not the vault entry id.
    const byId = new Map<string, SecretSummary>();
    for (const item of entriesRef.current) {
      byId.set(item.id, item);
      if (item.kind === 'passkey') {
        const nativeId = passkeyNativeId(item);
        if (!byId.has(nativeId)) byId.set(nativeId, item);
      }
    }
    const patches: MetadataPatch[] = [];
    for (const [id, at] of latest) {
      const entry = byId.get(id);
      const iso = new Date(at).toISOString();
      if (!entry || (entry.lastAutofilledAt && entry.lastAutofilledAt >= iso)) {
        continue;
      }
      patches.push({ id: entry.id, patch: { lastAutofilledAt: iso } });
    }
    if (patches.length === 0) {
      return;
    }
    // One index write and one list update for every fill since the last visit.
    try {
      await patchSecretMetadata(patches);
      applyPatchesToState(patches);
    } catch (error) {
      warn('Failed to record autofill usage', error);
    }
  }, [applyPatchesToState, applyVerifiedAppEvents]);
  const applyUsageEventsRef = useRef(applyUsageEvents);
  applyUsageEventsRef.current = applyUsageEvents;

  /**
   * Native -> vault: stores passkeys created through the system sign-in sheet as vault
   * entries (one batch), and only then confirms them natively. Deduped by native and
   * credential id. Resolves false when anything failed (nothing is lost: the native copy
   * stays unsynced and is retried). Runs are serialized.
   */
  const passkeySyncChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const syncNativePasskeys = useCallback((): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      // Deduping needs the real vault: with an unreadable index every passkey
      // would look new. Not synced means the native store is never wiped either.
      if (loadErrorRef.current !== null) {
        return false;
      }
      try {
        // Passkeys the user deleted whose native removal failed: retry it, and never
        // re-create them from the native copy below.
        let tombstones = await loadPasskeyTombstones();
        if (tombstones.length > 0) {
          const removed: string[] = [];
          for (const tombstone of tombstones) {
            try {
              await removeNativePasskey(tombstone.id);
              removed.push(tombstone.id);
            } catch (error) {
              warn('Failed to remove a deleted native passkey', error);
            }
          }
          if (removed.length > 0) {
            await removePasskeyTombstones(removed);
            tombstones = tombstones.filter((tombstone) => !removed.includes(tombstone.id));
          }
        }
        const deletedIds = new Set(tombstones.map((tombstone) => tombstone.id));
        const deletedCredentials = new Set(
          tombstones.map((tombstone) => tombstone.credentialId).filter((id): id is string => !!id),
        );
        const incoming = (await getUnsyncedPasskeys()) ?? [];
        if (incoming.length === 0) {
          lastPasskeySyncAtRef.current = Date.now();
          return true;
        }
        const { toCreate, allIds } = planPasskeySync(
          entriesRef.current,
          incoming.filter(
            (passkey) => !deletedIds.has(passkey.id) && !deletedCredentials.has(passkey.credentialId),
          ),
        );
        // Deleted ones are confirmed too, so they stop coming back as unsynced.
        for (const passkey of incoming) {
          if (deletedIds.has(passkey.id) || deletedCredentials.has(passkey.credentialId)) {
            allIds.push(passkey.id);
          }
        }
        if (toCreate.length > 0) {
          const taken = new Set(
            entriesRef.current.map((entry) => normalizeLabelForComparison(entry.label)),
          );
          const toSave = toCreate.map((passkey) => passkeyToEntry(passkey, taken));
          await saveSecretEntries(toSave);
          const summaries = toSave.map(toSecretSummary);
          const savedIds = new Set(summaries.map((summary) => summary.id));
          setEntries((current) => [
            ...summaries,
            ...current.filter((entry) => !savedIds.has(entry.id)),
          ]);
          toSave.length = 0;
          markBackupDirtyRef.current();
        }
        const marked = await markPasskeysSynced(allIds);
        if (marked) lastPasskeySyncAtRef.current = Date.now();
        return marked;
      } catch (error) {
        warn('Failed to sync passkeys from the sign-in sheet', error);
        return false;
      }
    };
    const next = passkeySyncChainRef.current.then(run, run);
    passkeySyncChainRef.current = next;
    return next;
  }, [setEntries]);
  const syncNativePasskeysRef = useRef(syncNativePasskeys);
  syncNativePasskeysRef.current = syncNativePasskeys;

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

  /** Applies an index read: the entries, or the load error (never "empty" on failure). */
  const applyIndexLoad = useCallback(
    (result: { entries: SecretSummary[]; skipped: number } | null) => {
      const error = result ? null : LOAD_ERROR_TEXT;
      entriesRef.current = result?.entries ?? [];
      loadErrorRef.current = error;
      setEntriesState(entriesRef.current);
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

  // Initial load.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [storedSettings, indexLoad, hasAuthHardware, enrolledLevel] =
        await Promise.all([
          loadVaultSettings(),
          readIndex(),
          LocalAuthentication.hasHardwareAsync().catch(() => false),
          LocalAuthentication.getEnrolledLevelAsync().catch(
            () => LocalAuthentication.SecurityLevel.NONE,
          ),
        ]);
      if (cancelled) {
        return;
      }

      const supportsAuth =
        hasAuthHardware &&
        enrolledLevel !== LocalAuthentication.SecurityLevel.NONE;

      settingsRef.current = storedSettings;
      supportsAuthRef.current = supportsAuth;
      setSettingsState(storedSettings);
      applyIndexLoad(indexLoad);
      setSupportsRuntimeDeviceAuth(supportsAuth);
      // Cold start is locked whenever real device auth is available.
      setSessionLocked(supportsAuth);
      setIsLoading(false);
      void refreshAutofillStatus();
      // Pending saves, usage events and passkeys only exist while autofill is on.
      if (storedSettings.autofillEnabled) {
        void refreshPendingSavesRef.current();
        void (async () => {
          await syncNativePasskeysRef.current();
          await applyUsageEventsRef.current();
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
  }, [applyIndexLoad, maybeAutoPrompt, readIndex, refreshAutofillStatus, setSessionLocked]);

  // Lock handling based on timestamps (JS timers pause in the background).
  useEffect(() => {
    const subscription = AppState.addEventListener(
      'change',
      (nextState: AppStateStatus) => {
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
            lockNow();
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
            lockNow();
          }
        }

        if (
          clipboardOwnedValueRef.current &&
          Date.now() >= clipboardDeadlineRef.current
        ) {
          void clearClipboardIfOwned();
        }

        void refreshAutofillStatus();
        // Nothing to poll natively while autofill is off (the service captures nothing).
        if (settingsRef.current.autofillEnabled) {
          void refreshPendingSavesRef.current();
          void (async () => {
            await syncNativePasskeysRef.current();
            await applyUsageEventsRef.current();
          })();
        }
        maybeAutoPrompt();
      },
    );

    return () => {
      subscription.remove();
    };
  }, [clearClipboardIfOwned, flushActivity, lockNow, maybeAutoPrompt, refreshAutofillStatus]);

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
      if (!(await syncNativePasskeysRef.current())) {
        warn('Skipped clearing the native store: passkey sync failed', null);
        return;
      }
      await clearAutofillCredentials();
    })().catch((error) => warn('Failed to clear autofill credentials', error));
  }, [isLoading, settings.autofillEnabled]);

  // Leftovers from a share before the app was killed (cleanup only: no QR encoder at startup).
  useEffect(() => {
    void loadWifiShareCleanupModule().clearWifiQrImages();
  }, []);

  useEffect(() => {
    return () => {
      if (clipboardTimeoutRef.current) {
        clearTimeout(clipboardTimeoutRef.current);
      }
      if (undoTimeoutRef.current) {
        clearTimeout(undoTimeoutRef.current);
      }
      if (wifiShareCleanupRef.current) {
        clearTimeout(wifiShareCleanupRef.current);
      }
      if (activityTimerRef.current) {
        clearTimeout(activityTimerRef.current);
      }
    };
  }, []);

  const authenticateForAccess = useCallback(
    async (promptMessage: string) => {
      if (!supportsAuthRef.current) {
        setStatusMessage({
          tone: 'error',
          text: 'Device authentication is not available on this device. Set up a screen lock or biometrics to use this protection.',
        });
        return false;
      }

      authInProgressRef.current = true;
      let userWasPresent = false;
      try {
        const result = await LocalAuthentication.authenticateAsync({
          promptMessage,
          cancelLabel: 'Cancel',
          disableDeviceFallback: false,
        });
        // Success or an explicit Cancel tap mean the user was here the whole time.
        userWasPresent = result.success || result.error === 'user_cancel';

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
      } finally {
        authInProgressRef.current = false;
        if (userWasPresent || AppState.currentState === 'active') {
          // The prompt itself moved AppState around; that is not a real exit.
          leftActiveAtRef.current = null;
        } else {
          // The prompt ended because the user left (Home during the prompt):
          // that's a real exit, so the normal lock rules apply.
          leftActiveAtRef.current ??= Date.now();
          if (LOCK_TIMEOUT_MS[settingsRef.current.lockTimeout] === 0) {
            lockNow();
          }
        }
      }
    },
    [lockNow],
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

  /**
   * Activity stamps are batched (see flushActivity): a burst of reveals and
   * copies costs one index write, and the list updates once.
   */
  const recordViewed = useCallback(
    (id: string) => recordActivity(id, { lastViewedAt: new Date().toISOString() }),
    [recordActivity],
  );

  const recordCopied = useCallback(
    (id: string) => recordActivity(id, { lastCopiedAt: new Date().toISOString() }),
    [recordActivity],
  );

  /** Refuses (with a status message) while the index couldn't be read. */
  const ensureIndexLoaded = useCallback(() => {
    if (loadErrorRef.current === null) {
      return true;
    }
    setStatusMessage({
      tone: 'error',
      text: "Your vault couldn't be read yet. Tap Retry first.",
    });
    return false;
  }, []);

  /** Passkey private keys never leave secure storage except for native sync and backups. */
  const isPasskeyId = useCallback(
    (id: string) => entriesRef.current.find((item) => item.id === id)?.kind === 'passkey',
    [],
  );

  /** Passkey refusal + reveal auth (per settings). */
  const authorizeReveal = useCallback(
    async (id: string) => {
      if (isPasskeyId(id)) {
        setStatusMessage({
          tone: 'info',
          text: "A passkey's private key can't be shown or copied.",
        });
        return false;
      }
      return ensureAccess('Authenticate to reveal this secret');
    },
    [ensureAccess, isPasskeyId],
  );

  /** The primary value as revealed, or null (with an error status) when it can't be read. */
  const resolveRevealedValue = useCallback((id: string, stored: string | null) => {
    const entry = entriesRef.current.find((item) => item.id === id);
    // An open Wi-Fi network has no stored value; that's not an error.
    const value = stored ?? (entry && isOpenWifi(entry) ? '' : null);
    if (value === null) {
      setStatusMessage({
        tone: 'error',
        text: 'This secret could not be loaded from secure storage.',
      });
    }
    return value;
  }, []);

  const revealSecret = useCallback(
    async (id: string, record = true) => {
      if (!(await authorizeReveal(id))) {
        return null;
      }
      const value = resolveRevealedValue(id, await loadProtectedSecretValue(id));
      if (value === null) {
        return null;
      }
      setStatusMessage(null);
      if (record) {
        recordViewed(id);
      }
      return value;
    },
    [authorizeReveal, recordViewed, resolveRevealedValue],
  );

  const revealSecretBundle = useCallback(
    async (id: string): Promise<SecretBundle | null> => {
      if (!(await authorizeReveal(id))) {
        return null;
      }
      // One round trip after auth: value, secret fields and 2FA in parallel.
      const [stored, secretFields, totp] = await Promise.all([
        loadProtectedSecretValue(id),
        loadSecretFields(id),
        loadTotpUri(id),
      ]);
      const secret = resolveRevealedValue(id, stored);
      if (secret === null) {
        return null;
      }
      setStatusMessage(null);
      recordViewed(id);
      return { secret, secretFields, totp };
    },
    [authorizeReveal, recordViewed, resolveRevealedValue],
  );

  const revealTotp = useCallback(
    async (id: string): Promise<TotpParams | null> => {
      const didAuthenticate = await ensureAccess(
        'Authenticate to show the 2FA code',
      );
      if (!didAuthenticate) {
        return null;
      }
      const uri = await loadTotpUri(id);
      const params = uri ? parseTotp(uri) : null;
      if (!params) {
        setStatusMessage({ tone: 'error', text: 'No 2FA secret saved.' });
        return null;
      }
      setStatusMessage(null);
      recordViewed(id);
      return params;
    },
    [ensureAccess, recordViewed],
  );

  /**
   * The Codes view: every entry's 2FA parameters after ONE auth prompt (per the
   * reveal setting). Null on cancel. Not stamped as "viewed" (opening the list
   * of codes isn't using each entry). The caller keeps the result in component
   * state only and drops it on lock.
   */
  const revealAllTotp = useCallback(async (): Promise<Record<string, TotpParams> | null> => {
    const withTotp = entriesRef.current.filter((entry) => entry.hasTotp);
    if (withTotp.length === 0) {
      return {};
    }
    const justUnlocked = Date.now() - unlockedByAuthAtRef.current < CODES_AFTER_UNLOCK_MS;
    const didAuthenticate =
      justUnlocked || (await ensureAccess('Authenticate to show your 2FA codes'));
    if (!didAuthenticate) {
      return null;
    }
    const loaded = await mapWithConcurrency(withTotp, BULK_READ_CONCURRENCY, async (entry) => {
      const uri = await loadTotpUri(entry.id).catch(() => null);
      return [entry.id, uri ? parseTotp(uri) : null] as const;
    });
    const result: Record<string, TotpParams> = {};
    let unreadable = 0;
    for (const [id, params] of loaded) {
      if (params) result[id] = params;
      else unreadable += 1;
    }
    setStatusMessage(
      unreadable > 0
        ? {
            tone: 'error',
            text: `${unreadable} 2FA ${unreadable === 1 ? 'code' : 'codes'} couldn’t be read.`,
          }
        : null,
    );
    return result;
  }, [ensureAccess]);

  const copyValue = useCallback(
    async (value: string, noun: string) => {
      const timeout = settingsRef.current.clipboardTimeout;
      const ms = getClipboardTimeoutMs(timeout);

      const copiedNatively = await copySensitiveText(value, ms);
      if (!copiedNatively) {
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

  const copySecret = useCallback(
    async (id: string) => {
      const value = await revealSecret(id, false);
      if (value === '') {
        setStatusMessage({ tone: 'info', text: 'This network has no password.' });
        return false;
      }
      if (!value) {
        return false;
      }
      const entry = entriesRef.current.find((item) => item.id === id);
      const kind = entry ? resolveEntryKind(entry) : 'login';
      const noun =
        kind === 'card' || kind === 'apiKey' || kind === 'note'
          ? ENTRY_TEMPLATES[kind].primaryLabel
          : 'Password';
      const copied = await copyValue(value, noun);
      if (copied) {
        recordCopied(id);
      }
      return copied;
    },
    [copyValue, recordCopied, revealSecret],
  );

  const copyUsername = useCallback(
    async (id: string) => {
      const username = entriesRef.current
        .find((entry) => entry.id === id)
        ?.username?.trim();
      if (!username) {
        setStatusMessage({ tone: 'error', text: 'No username saved.' });
        return false;
      }
      return copyValue(username, 'Username');
    },
    [copyValue],
  );

  const copyField = useCallback(
    async (id: string, key: string) => {
      const field = entriesRef.current
        .find((entry) => entry.id === id)
        ?.fields?.find((item) => item.key === key);
      const value = field?.value?.trim();
      if (!field || !value) {
        setStatusMessage({ tone: 'error', text: 'Nothing to copy.' });
        return false;
      }
      return copyValue(value, field.label);
    },
    [copyValue],
  );

  const copySecretField = useCallback(
    async (id: string, key: string) => {
      if (isPasskeyId(id)) {
        return false;
      }
      const didAuthenticate = await ensureAccess(
        'Authenticate to copy this value',
      );
      if (!didAuthenticate) {
        return false;
      }
      const fields = await loadSecretFields(id);
      const field = fields.find((item) => item.key === key);
      if (!field || !field.value) {
        setStatusMessage({
          tone: 'error',
          text: 'This value could not be loaded from secure storage.',
        });
        return false;
      }
      const copied = await copyValue(field.value, field.label);
      if (copied) {
        recordCopied(id);
      }
      return copied;
    },
    [copyValue, ensureAccess, isPasskeyId, recordCopied],
  );

  const copyTotpCode = useCallback(
    async (id: string) => {
      const params = await revealTotp(id);
      if (!params) {
        return false;
      }
      const { code } = generateTotp(params);
      const copied = await copyValue(code, '2FA code');
      if (copied) {
        recordCopied(id);
      }
      return copied;
    },
    [copyValue, recordCopied, revealTotp],
  );

  /**
   * Copies the current code for parameters the Codes view already revealed
   * (after its auth), so tapping a visible code doesn't prompt again. Computes
   * the code now, never a stale one from the screen.
   */
  const copyTotpValue = useCallback(
    async (id: string, params: TotpParams) => {
      if (!entriesRef.current.some((entry) => entry.id === id && entry.hasTotp)) {
        return false;
      }
      const { code } = generateTotp(params);
      const copied = await copyValue(code, '2FA code');
      if (copied) {
        recordCopied(id);
      }
      return copied;
    },
    [copyValue, recordCopied],
  );

  const loadPasswordHistory = useCallback(
    async (id: string): Promise<PasswordHistoryItem[] | null> => {
      if (isPasskeyId(id)) {
        return null;
      }
      const didAuthenticate = await ensureAccess(
        'Authenticate to view password history',
      );
      if (!didAuthenticate) {
        return null;
      }
      setStatusMessage(null);
      return loadStoredHistory(id);
    },
    [ensureAccess, isPasskeyId],
  );

  const copyHistoryValue = useCallback(
    async (id: string, index: number) => {
      const history = await loadPasswordHistory(id);
      const item = history?.[index];
      if (!item) {
        return false;
      }
      return copyValue(item.value, 'Previous password');
    },
    [copyValue, loadPasswordHistory],
  );

  const syncAutofillEntry = useCallback(
    async (summary: SecretSummary, secret: string, totp?: string | null) => {
      if (!settingsRef.current.autofillEnabled || summary.kind === 'passkey') {
        return;
      }
      try {
        if (mirrorsToAutofill(summary)) {
          await upsertAutofillCredential({
            id: summary.id,
            label: summary.label,
            username: summary.username ?? '',
            password: secret,
            websites: summary.websites ?? [],
            ...(summary.appCerts ? { appCerts: summary.appCerts } : {}),
            ...(totp ? { totp } : {}),
          });
        } else {
          await removeAutofillCredential(summary.id);
        }
      } catch (error) {
        console.warn('Failed to sync autofill credential', error);
      }
    },
    [],
  );

  const removeAutofillEntry = useCallback(async (id: string) => {
    if (!settingsRef.current.autofillEnabled) {
      return;
    }
    try {
      await removeAutofillCredential(id);
    } catch (error) {
      console.warn('Failed to remove autofill credential', error);
    }
  }, []);

  const dismissPendingSave = useCallback(async (id: string) => {
    pendingSavesRef.current = pendingSavesRef.current.filter(
      (item) => item.id !== id,
    );
    setPendingSaves(pendingSavesRef.current);
    await discardPendingSave(id);
  }, []);

  const saveDraft = useCallback(
    async (draft: SecretDraft, options?: { pendingSaveId?: string }) => {
      // Passkeys only come from the sign-in sheet; an existing one can change label,
      // folder, tags and notes (its key and public fields are kept as stored).
      const editingPasskey =
        !!draft.id && entriesRef.current.find((e) => e.id === draft.id)?.kind === 'passkey';
      if (draft.kind === 'passkey' && !editingPasskey) {
        setStatusMessage({
          tone: 'error',
          text: "Passkeys are created through Android's sign-in sheet.",
        });
        return false;
      }
      if (
        !draft.label.trim() ||
        (!draft.secret.trim() &&
          !isOpenWifi(draft) &&
          !editingPasskey &&
          !isCodeOnlyDraft(draft))
      ) {
        setStatusMessage({
          tone: 'error',
          text: 'Label and secret value are required.',
        });
        return false;
      }
      if (saveInFlightRef.current) {
        return false;
      }
      // Duplicate checks and history need the real vault, not an unreadable one.
      if (!ensureIndexLoaded()) {
        return false;
      }
      saveInFlightRef.current = true;
      try {
        if (
          draft.kind === 'wifi' &&
          !(draft.fields ?? []).find((field) => field.key === 'ssid')?.value.trim()
        ) {
          setStatusMessage({
            tone: 'error',
            text: 'Network name is required.',
          });
          return false;
        }

        const normalizedDraftLabel = normalizeLabelForComparison(draft.label);
        const hasDuplicateLabel = entriesRef.current.some(
          (entry) =>
            entry.id !== draft.id &&
            normalizeLabelForComparison(entry.label) === normalizedDraftLabel,
        );

        if (hasDuplicateLabel) {
          setStatusMessage({
            tone: 'error',
            text: 'A secret with this name already exists.',
          });
          return false;
        }

        if (draft.totp?.trim() && !parseTotp(draft.totp)) {
          setStatusMessage({
            tone: 'error',
            text: "That 2FA secret isn't valid",
          });
          return false;
        }

        try {
          const existingEntry = draft.id
            ? entriesRef.current.find((entry) => entry.id === draft.id)
            : undefined;
          const created = createSecretEntry(
            draft,
            existingEntry?.pinned ?? false,
          );
          let nextEntry = created;

          if (existingEntry && editingPasskey) {
            const currentSecret = await loadProtectedSecretValue(existingEntry.id, {
              strict: true,
            });
            if (!currentSecret) {
              throw new Error('The passkey key could not be read');
            }
            nextEntry = {
              ...existingEntry,
              label: created.label,
              notes: created.notes,
              tags: created.tags,
              collection: created.collection,
              updatedAt: created.updatedAt,
              secret: currentSecret,
            };
          } else if (existingEntry) {
            // Strict: a failed read must abort the save, not erase the history.
            const [currentSecret, currentHistory] = await Promise.all([
              loadProtectedSecretValue(existingEntry.id, { strict: true }),
              loadStoredHistory(existingEntry.id, { strict: true }),
            ]);
            let history = currentHistory;
            let passwordChangedAt = existingEntry.passwordChangedAt;
            if (currentSecret && currentSecret !== created.secret) {
              history = [
                { value: currentSecret, replacedAt: created.updatedAt },
                ...currentHistory,
              ].slice(0, MAX_HISTORY);
              passwordChangedAt = created.updatedAt;
            }
            nextEntry = {
              ...existingEntry,
              ...created,
              passwordChangedAt,
              history,
              historyCount: history.length,
            };
          } else {
            nextEntry = { ...created, historyCount: 0 };
          }

          await saveSecretEntry(nextEntry);
          const summary = toSecretSummary(nextEntry);
          setEntries((current) => [
            summary,
            ...current.filter((entry) => entry.id !== nextEntry.id),
          ]);
          setStatusMessage(null);
          markBackupDirty();
          await syncAutofillEntry(summary, nextEntry.secret, nextEntry.totp);
          if (options?.pendingSaveId) {
            await dismissPendingSave(options.pendingSaveId);
          }
          return true;
        } catch (error) {
          console.warn('Failed to save protected secret', error);
          setStatusMessage({
            tone: 'error',
            text: 'Saving failed. Make sure device security is enabled and try again.',
          });
          return false;
        }
      } finally {
        saveInFlightRef.current = false;
      }
    },
    [dismissPendingSave, ensureIndexLoaded, markBackupDirty, setEntries, syncAutofillEntry],
  );

  const deleteSecret = useCallback(
    async (id: string) => {
      try {
        const entry = entriesRef.current.find((item) => item.id === id);
        if (!entry) {
          return false;
        }

        const didAuthenticate = await ensureAccess('Authenticate to delete this secret');
        if (!didAuthenticate) {
          return false;
        }

        // Best effort: an entry whose value can't be read must still be deletable;
        // Undo then restores whatever could be read.
        const [secret, secretFields, totp, history] = await Promise.all([
          loadProtectedSecretValue(id).then((value) => value ?? ''),
          loadSecretFields(id),
          loadTotpUri(id),
          loadStoredHistory(id),
        ]);

        // Written first: a crash or failed native removal below must not let the sync
        // bring the passkey back. Dropped once the native copy is gone (or on undo).
        if (entry.kind === 'passkey') {
          await addPasskeyTombstone({
            id: passkeyNativeId(entry),
            credentialId: passkeyCredentialId(entry),
          });
        }
        await deleteSecretEntry(id);
        setEntries((current) => current.filter((item) => item.id !== id));
        // Immediately, not after the undo window: Undo marks dirty again.
        markBackupDirty();
        clearPendingUndo();
        // Screen-reader users need longer to find the Undo button (WCAG 2.2.1).
        const screenReader = await Promise.resolve()
          .then(() => AccessibilityInfo.isScreenReaderEnabled())
          .catch(() => false);
        // The vault may have locked during the awaits above: lockNow already ran and
        // won't clear a buffer created after it, so don't keep plaintext past a lock.
        if (sessionLockedRef.current) {
          setStatusMessage(null);
          await removeAutofillEntry(id);
          if (entry.kind === 'passkey') {
            await removeNativePasskey(passkeyNativeId(entry)).then(
              () => removePasskeyTombstones([passkeyNativeId(entry)]),
              () => undefined,
            );
          }
          return true;
        }
        // Kept in a ref only (never in shared state); lock clears it.
        pendingUndoRef.current = {
          ...entry,
          secret,
          secretFields,
          totp,
          history,
        };
        setUndoLabel(entry.label);
        undoTimeoutRef.current = setTimeout(
          clearPendingUndo,
          screenReader ? UNDO_WINDOW_SCREEN_READER_MS : UNDO_WINDOW_MS,
        );
        // The undo banner names the entry and announces itself; no second toast.
        setStatusMessage(null);
        await removeAutofillEntry(id);
        if (entry.kind === 'passkey') {
          try {
            await removeNativePasskey(passkeyNativeId(entry));
            await removePasskeyTombstones([passkeyNativeId(entry)]);
          } catch (error) {
            warn('Failed to remove the native passkey', error);
          }
        }
        return true;
      } catch (error) {
        console.warn('Failed to delete protected secret', error);
        setStatusMessage({
          tone: 'error',
          text: 'Delete failed. Please try again.',
        });
        return false;
      }
    },
    [clearPendingUndo, ensureAccess, markBackupDirty, removeAutofillEntry, setEntries],
  );

  const undoDelete = useCallback(async () => {
    const pending = pendingUndoRef.current;
    if (!pending || undoInFlightRef.current) {
      return;
    }
    // A double tap must not restore (and mirror to autofill) the entry twice.
    undoInFlightRef.current = true;

    try {
      await saveSecretEntry(pending);
      const summary = toSecretSummary(pending);
      if (summary.kind === 'passkey') {
        await removePasskeyTombstones([passkeyNativeId(summary)]);
      }
      setEntries((current) => [
        summary,
        ...current.filter((entry) => entry.id !== pending.id),
      ]);
      clearPendingUndo();
      setStatusMessage({
        tone: 'success',
        text: `Restored “${summary.label}”.`,
      });
      markBackupDirty();
      await syncAutofillEntry(summary, pending.secret, pending.totp);
      if (summary.kind === 'passkey' && settingsRef.current.autofillEnabled) {
        const native = entryToNativePasskey(summary, pending.secret);
        if (native) {
          try {
            await upsertNativePasskeys([native]);
          } catch (error) {
            warn('Failed to restore the native passkey', error);
          }
        }
      }
    } catch (error) {
      console.warn('Failed to undo deletion', error);
      setStatusMessage({
        tone: 'error',
        text: 'Undo failed. Please try again.',
      });
    } finally {
      undoInFlightRef.current = false;
    }
  }, [clearPendingUndo, markBackupDirty, setEntries, syncAutofillEntry]);

  const loadDraftForEditing = useCallback(
    async (entry: SecretSummary): Promise<SecretDraft | null> => {
      if (entry.kind === 'passkey') {
        // No auth and no key: only label, folder, tags and notes are editable.
        return {
          ...createEmptyDraft('passkey'),
          id: entry.id,
          createdAt: entry.createdAt,
          label: entry.label,
          notes: entry.notes ?? '',
          tags: entry.tags.join(', '),
          collection: entry.collection ?? '',
          username: entry.username ?? '',
          fields: entry.fields ?? [],
        };
      }
      const bundle = await revealSecretBundle(entry.id);
      if (!bundle) {
        return null;
      }

      const kind = resolveEntryKind(entry);
      const base = createEmptyDraft(kind);
      const merge = (
        template: EntryField[],
        saved: EntryField[] | undefined,
      ): EntryField[] => {
        const result = template.map((field) => {
          const match = saved?.find((item) => item.key === field.key);
          return match && match.value !== ''
            ? { ...field, value: match.value }
            : field;
        });
        // Preserve fields that are no longer part of the template.
        for (const item of saved ?? []) {
          if (!result.some((field) => field.key === item.key)) {
            result.push(item);
          }
        }
        return result;
      };

      return {
        id: entry.id,
        createdAt: entry.createdAt,
        label: entry.label,
        secret: bundle.secret,
        notes: entry.notes ?? '',
        tags: entry.tags.join(', '),
        collection: entry.collection ?? '',
        username: entry.username ?? '',
        websites: (entry.websites ?? []).join(', '),
        appCerts: entry.appCerts,
        kind,
        fields: merge(base.fields, entry.fields),
        secretFields: merge(base.secretFields, bundle.secretFields),
        totp: bundle.totp ?? '',
      };
    },
    [revealSecretBundle],
  );

  const togglePinned = useCallback(
    async (entry: SecretSummary) => {
      try {
        const current =
          entriesRef.current.find((item) => item.id === entry.id) ?? entry;
        const pinned = !current.pinned;
        await patchSecretMetadata([{ id: entry.id, patch: { pinned } }]);
        setEntries((list) =>
          list.map((item) => (item.id === entry.id ? { ...item, pinned } : item)),
        );
        // Say what pinning does: the icon alone doesn't explain it.
        setStatusMessage({
          tone: 'success',
          text: pinned ? 'Pinned to the top of your vault.' : 'Removed from Pinned.',
        });
        return true;
      } catch (error) {
        console.warn('Failed to update pinned state', error);
        setStatusMessage({
          tone: 'error',
          text: 'Pin update failed. Please try again.',
        });
        return false;
      }
    },
    [setEntries],
  );

  const analyzePasswordHealth = useCallback(async () => {
    const didAuthenticate = await ensureStrongAccess(
      'Authenticate to check password health',
    );
    if (!didAuthenticate) {
      return null;
    }
    const values = new Map<string, string>();
    try {
      const passwordEntries = entriesRef.current.filter(
        (entry) => ENTRY_TEMPLATES[resolveEntryKind(entry)].primaryIsPassword,
      );
      let unreadableCount = 0;
      await mapWithConcurrency(passwordEntries, BULK_READ_CONCURRENCY, async (entry) => {
        try {
          // Strict, so "couldn't read" is counted instead of looking like "no password".
          const value = await loadProtectedSecretValue(entry.id, { strict: true });
          if (value) {
            values.set(entry.id, value);
          }
        } catch (error) {
          unreadableCount += 1;
          warn('Failed to read an entry for the health check', error);
        }
      });
      setStatusMessage(
        unreadableCount > 0
          ? {
              tone: 'info',
              text: `${unreadableCount} ${unreadableCount === 1 ? 'entry' : 'entries'} couldn't be read and ${unreadableCount === 1 ? 'was' : 'were'} left out of the check.`,
            }
          : null,
      );
      return { ...computePasswordHealth(entriesRef.current, values), unreadableCount };
    } catch (error) {
      warn('Failed to analyze password health', error);
      setStatusMessage({
        tone: 'error',
        text: 'Could not check password health. Please try again.',
      });
      return null;
    } finally {
      values.clear();
    }
  }, [ensureStrongAccess]);

  const exportBackup = useCallback(
    async (password: string) => {
      const backup = loadBackupModule();
      if (password.length < backup.MIN_BACKUP_PASSWORD_LENGTH) {
        setStatusMessage({
          tone: 'error',
          text: `Use a backup password of at least ${backup.MIN_BACKUP_PASSWORD_LENGTH} characters.`,
        });
        return null;
      }
      if (!ensureIndexLoaded()) {
        return null;
      }
      if (entriesRef.current.length === 0) {
        setStatusMessage({
          tone: 'info',
          text: 'Your vault is empty, so there is nothing to back up yet.',
        });
        return null;
      }

      const didAuthenticate = await ensureStrongAccess(
        'Authenticate to export an encrypted backup',
      );
      if (!didAuthenticate) {
        return null;
      }

      type PayloadEntry = Parameters<typeof BackupModule.buildBackupPayload>[0][number];
      let payloadEntries: PayloadEntry[] = [];
      let plaintext = '';
      try {
        // Strict and all-or-nothing (same rule as automatic backups): a backup
        // the user may restore from after wiping the phone must never silently
        // miss a value it couldn't read.
        const read = await readEntriesForBackup(entriesRef.current, (error) =>
          warn('Failed to read an entry for backup', error),
        );
        if (!read.ok) {
          const { unreadable } = read;
          setStatusMessage({
            tone: 'error',
            text: `${unreadable} ${unreadable === 1 ? 'entry' : 'entries'} couldn't be read, so no backup was created. Please try again.`,
          });
          return null;
        }
        payloadEntries = read.entries;
        if (payloadEntries.length === 0) {
          setStatusMessage({
            tone: 'info',
            text: 'Your vault is empty, so there is nothing to back up yet.',
          });
          return null;
        }
        plaintext = JSON.stringify(
          backup.buildBackupPayload(
            payloadEntries,
            Constants.expoConfig?.version ?? 'unknown',
          ),
        );
        const text = await backup.encryptBackup(plaintext, password);
        const now = new Date();
        const uri = await backup.writeBackupFile(backup.backupFileName(now), text);
        setStatusMessage({ tone: 'success', text: 'Encrypted backup created.' });
        return uri;
      } catch (error) {
        warn('Failed to export backup', error);
        setStatusMessage({
          tone: 'error',
          text: 'Could not create the backup. Please try again.',
        });
        return null;
      } finally {
        payloadEntries.length = 0;
        payloadEntries = [];
        plaintext = '';
      }
    },
    [ensureIndexLoaded, ensureStrongAccess],
  );

  const importBackup = useCallback(
    async (
      fileUri: string,
      password: string,
    ): Promise<BackupImportResult | null> => {
      const backup = loadBackupModule();
      // Merging plans against the vault; an unreadable one would duplicate everything.
      if (!ensureIndexLoaded()) {
        return null;
      }
      let plaintext = '';
      try {
        const text = await backup.readBackupFile(fileUri);
        try {
          plaintext = await backup.decryptBackup(text, password);
        } catch (error) {
          const code = error instanceof backup.BackupError ? error.code : null;
          setStatusMessage({
            tone: 'error',
            text:
              code === 'wrong-password'
                ? 'Wrong password or damaged backup'
                : code === 'unsupported-version'
                  ? 'This backup was made by a newer version of Secret Vault.'
                  : "That file isn't a Secret Vault backup.",
          });
          return null;
        }

        const payload = backup.parseBackupPayload(plaintext);
        if (!payload) {
          setStatusMessage({
            tone: 'error',
            text: 'Wrong password or damaged backup',
          });
          return null;
        }

        const plan = backup.planBackupMerge(entriesRef.current, payload.entries);
        const toSave = plan.toWrite.map((item) => {
          const websites = item.summary.websites;
          return {
            ...item.summary,
            websites: websites ? normalizeWebsites(websites.join(' ')) : undefined,
            secret: item.secret,
            secretFields: item.secretFields,
            totp: item.totp,
            history: item.history,
          };
        });
        // One index write and one list update for the whole import.
        await saveSecretEntries(toSave);
        const summaries = toSave.map(toSecretSummary);
        const savedIds = new Set(summaries.map((summary) => summary.id));
        setEntries((current) => [
          ...summaries,
          ...current.filter((entry) => !savedIds.has(entry.id)),
        ]);
        if (settingsRef.current.autofillEnabled) {
          try {
            await upsertAutofillCredentials(
              toSave.filter(mirrorsToAutofill).map((item) => ({
                id: item.id,
                label: item.label,
                username: item.username ?? '',
                password: item.secret,
                websites: item.websites ?? [],
                ...(item.appCerts ? { appCerts: item.appCerts } : {}),
                ...(item.totp ? { totp: item.totp } : {}),
              })),
            );
          } catch (error) {
            warn('Failed to sync imported logins to autofill', error);
          }
        }
        if (settingsRef.current.autofillEnabled) {
          try {
            const natives = toSave
              .filter((item) => item.kind === 'passkey')
              .map((item) => entryToNativePasskey(item, item.secret))
              .filter((item): item is NativePasskey => item !== null);
            await upsertNativePasskeys(natives);
          } catch (error) {
            warn('Failed to sync restored passkeys to the sign-in sheet', error);
          }
        }
        toSave.length = 0;
        if (plan.toWrite.length > 0) markBackupDirty();

        setStatusMessage({
          tone: 'success',
          text: `Imported ${plan.toWrite.length} ${plan.toWrite.length === 1 ? 'entry' : 'entries'}.`,
        });
        return {
          imported: plan.toWrite.length,
          skippedExisting: plan.skippedExisting,
          renamed: plan.renamed,
        };
      } catch (error) {
        warn('Failed to import backup', error);
        setStatusMessage({
          tone: 'error',
          text: 'Could not read that backup file.',
        });
        return null;
      } finally {
        plaintext = '';
      }
    },
    [ensureIndexLoaded, markBackupDirty, setEntries],
  );

  const previewImport = useCallback(
    async (
      fileUri: string,
      source?: ImportModule.ImportSource,
    ): Promise<ImportModule.ImportPreview | null> => {
      const backup = loadBackupModule();
      const importer = loadImportModule();
      pendingImportRef.current = null;
      try {
        const text = await backup.readBackupFile(fileUri);
        const parsed = importer.parseImportText(text, source);
        pendingImportRef.current = { parsed, uri: fileUri };
        const plan = importer.planImport(parsed, entriesRef.current);
        return importer.buildPreview(parsed, plan);
      } catch (error) {
        if (error instanceof importer.ImportError) {
          if (error.code === 'unrecognized' && !source) {
            // Ask the user to pick the source (detection failed).
            pendingImportRef.current = { parsed: null, uri: fileUri };
            return importer.emptyPreview();
          }
          setStatusMessage({ tone: 'error', text: error.message });
        } else {
          warn('Failed to read import file', error);
          setStatusMessage({ tone: 'error', text: 'Could not read that file.' });
        }
        await backup.deleteBackupFile(fileUri);
        return null;
      }
    },
    [],
  );

  const runImportCommit = useCallback(async (): Promise<ImportModule.ImportSummary | null> => {
    const pending = pendingImportRef.current;
    if (!pending?.parsed) {
      return null;
    }
    const parsed = pending.parsed;
    const importer = loadImportModule();
    if (!ensureIndexLoaded()) {
      return null;
    }
    const didAuthenticate = await ensureStrongAccess('Confirm to import passwords');
    if (!didAuthenticate) {
      return null;
    }
    if (pendingImportRef.current !== pending) {
      return null;
    }
    try {
      // Re-plan against the vault as it is now (duplicates, unique names).
      const plan = importer.planImport(parsed, entriesRef.current);
      const toSave = plan.toSave.map(({ draft, pinned }) => createSecretEntry(draft, pinned));
      // One index write and one list update for the whole import.
      await saveSecretEntries(toSave);
      const summaries = toSave.map(toSecretSummary);
      const savedIds = new Set(summaries.map((summary) => summary.id));
      setEntries((current) => [
        ...summaries,
        ...current.filter((entry) => !savedIds.has(entry.id)),
      ]);
      if (settingsRef.current.autofillEnabled) {
        try {
          await upsertAutofillCredentials(
            toSave.filter(mirrorsToAutofill).map((item) => ({
              id: item.id,
              label: item.label,
              username: item.username ?? '',
              password: item.secret,
              websites: item.websites ?? [],
              ...(item.appCerts ? { appCerts: item.appCerts } : {}),
              ...(item.totp ? { totp: item.totp } : {}),
            })),
          );
        } catch (error) {
          warn('Failed to sync imported logins to autofill', error);
        }
      }
      toSave.length = 0;
      if (plan.toSave.length > 0) markBackupDirty();
      const preview = importer.buildPreview(parsed, plan);
      await discardImportPreview();
      setStatusMessage({
        tone: 'success',
        text: `Imported ${plan.toSave.length} ${plan.toSave.length === 1 ? 'item' : 'items'}.`,
      });
      return {
        source: parsed.source,
        imported: plan.toSave.length,
        logins: plan.logins,
        notes: plan.notes,
        cards: plan.cards,
        duplicates: plan.duplicates,
        skippedTotal: preview.skippedTotal,
        renamed: plan.renamed,
      };
    } catch (error) {
      warn('Failed to import entries', error);
      setStatusMessage({ tone: 'error', text: 'Could not save the imported items.' });
      return null;
    }
  }, [discardImportPreview, ensureIndexLoaded, ensureStrongAccess, markBackupDirty, setEntries]);

  const importCommitInFlightRef = useRef(false);
  const commitImport = useCallback(async (): Promise<ImportModule.ImportSummary | null> => {
    // A double tap must not run two auth prompts and two saves for one file.
    if (importCommitInFlightRef.current) {
      return null;
    }
    importCommitInFlightRef.current = true;
    try {
      return await runImportCommit();
    } finally {
      importCommitInFlightRef.current = false;
    }
  }, [runImportCommit]);

  const discardExportedBackup = useCallback(async (fileUri: string) => {
    const backup = loadBackupModule();
    await backup.deleteBackupFile(fileUri);
  }, []);

  const joinWifiNetwork = useCallback(
    async (id: string) => {
      const entry = entriesRef.current.find((item) => item.id === id);
      const wifi = entry ? wifiDetails(entry) : null;
      if (!wifi) {
        setStatusMessage({ tone: 'error', text: 'Add the network name first.' });
        return false;
      }
      const password = await revealSecret(id, false);
      if (password === null) {
        return false;
      }
      // The system's "Save this network?" dialog sends the app to the background.
      settingsExcursionStartedAtRef.current = Date.now();
      const result = await addWifiNetwork({ ...wifi, password });
      settingsExcursionStartedAtRef.current = 0;
      switch (result) {
        case 'saved':
          setStatusMessage({
            tone: 'success',
            text: `Saved ${wifi.ssid}. Your phone joins it when it's in range.`,
          });
          return true;
        case 'exists':
          setStatusMessage({ tone: 'info', text: `${wifi.ssid} is already saved on this phone.` });
          return true;
        case 'cancelled':
          setStatusMessage(null);
          return false;
        case 'unsupported':
          setStatusMessage({
            tone: 'info',
            text: "This phone can't add this network for you. Copy the password and join from Wi-Fi settings.",
          });
          return false;
        default:
          setStatusMessage({
            tone: 'error',
            text: 'Could not save the network. Try again or join from Wi-Fi settings.',
          });
          return false;
      }
    },
    [revealSecret],
  );

  const shareWifiQrImage = useCallback(async (ssid: string, payload: string) => {
    const wifiShare = loadWifiShareModule();
    try {
      if (!(await Sharing.isAvailableAsync())) {
        setStatusMessage({ tone: 'info', text: "Sharing isn't available on this device." });
        return false;
      }
      const uri = await wifiShare.writeWifiQrImage(ssid, payload);
      // The share sheet and Quick Share/AirDrop count as staying in the app.
      settingsExcursionStartedAtRef.current = Date.now();
      try {
        await Sharing.shareAsync(uri, {
          mimeType: 'image/png',
          UTI: 'public.png',
          dialogTitle: `Share ${ssid}`,
        });
      } finally {
        settingsExcursionStartedAtRef.current = 0;
        // Not right away: the receiving app may still be reading the file.
        if (wifiShareCleanupRef.current) clearTimeout(wifiShareCleanupRef.current);
        wifiShareCleanupRef.current = setTimeout(() => {
          wifiShareCleanupRef.current = null;
          void wifiShare.clearWifiQrImages();
        }, WIFI_SHARE_CLEANUP_MS);
      }
      return true;
    } catch (error) {
      warn('Failed to share Wi-Fi QR image', error);
      setStatusMessage({ tone: 'error', text: 'Could not share the QR code. Please try again.' });
      return false;
    }
  }, []);

  /**
   * Re-reads pending saves from the native store, keeping METADATA only: the
   * captured passwords are dropped here and read again on demand
   * (readPendingSavePassword) when the user saves or applies one.
   */
  const refreshPendingSaves = useCallback(async () => {
    const native = (await getPendingSaves()) ?? [];
    const next: PendingSave[] = native
      .map((item) => ({
        id: item.id,
        username: item.username,
        // Android sends null for missing values; the TS type means "absent".
        webDomain: item.webDomain ?? undefined,
        packageName: item.packageName ?? undefined,
        displayName: item.displayName,
        createdAt: item.createdAt,
      }))
      .sort((left, right) => left.createdAt - right.createdAt);
    if (JSON.stringify(next) === JSON.stringify(pendingSavesRef.current)) {
      return;
    }
    pendingSavesRef.current = next;
    setPendingSaves(next);
  }, []);

  /** The captured password of one pending save, straight from the native store; null if gone. */
  const readPendingSavePassword = useCallback(async (id: string) => {
    try {
      const native = (await getPendingSaves()) ?? [];
      const password = native.find((item) => item.id === id)?.password;
      return typeof password === 'string' ? password : null;
    } catch (error) {
      warn('Failed to read a pending save', error);
      return null;
    }
  }, []);

  const pendingSaveGone = useCallback(() => {
    setStatusMessage({ tone: 'error', text: 'That saved login is no longer available.' });
    void refreshPendingSaves();
  }, [refreshPendingSaves]);

  const draftFromPendingSave = useCallback(
    async (id: string): Promise<SecretDraft | null> => {
      const pending = pendingSavesRef.current.find((item) => item.id === id);
      if (!pending) {
        return null;
      }
      const password = await readPendingSavePassword(id);
      if (password === null) {
        pendingSaveGone();
        return null;
      }
      const name = pending.displayName.trim();
      return {
        ...createEmptyDraft('login'),
        label: name ? name.charAt(0).toUpperCase() + name.slice(1) : '',
        username: pending.username,
        secret: password,
        websites: pending.webDomain ?? pending.packageName ?? '',
      };
    },
    [pendingSaveGone, readPendingSavePassword],
  );

  const findPendingSaveMatch = useCallback((id: string) => {
    const pending = pendingSavesRef.current.find((item) => item.id === id);
    if (!pending) {
      return null;
    }
    const host = (pending.webDomain ?? pending.packageName ?? '').toLowerCase();
    const username = pending.username.trim().toLowerCase();
    if (!host) {
      return null;
    }
    return (
      entriesRef.current.find(
        (entry) =>
          resolveEntryKind(entry) === 'login' &&
          (entry.username ?? '').trim().toLowerCase() === username &&
          (entry.websites ?? []).some((site) => hostMatches(host, site)),
      ) ?? null
    );
  }, []);

  const applyPendingSaveToEntry = useCallback(
    async (pendingId: string, entryId: string) => {
      const pending = pendingSavesRef.current.find(
        (item) => item.id === pendingId,
      );
      const entry = entriesRef.current.find((item) => item.id === entryId);
      if (!pending || !entry) {
        return false;
      }
      if (!ensureIndexLoaded()) {
        return false;
      }
      const didAuthenticate = await ensureAccess(
        'Authenticate to update this password',
      );
      if (!didAuthenticate) {
        return false;
      }
      const newPassword = await readPendingSavePassword(pendingId);
      if (newPassword === null) {
        pendingSaveGone();
        return false;
      }

      try {
        const [currentSecret, currentHistory] = await Promise.all([
          loadProtectedSecretValue(entryId, { strict: true }),
          loadStoredHistory(entryId, { strict: true }),
        ]);
        const now = new Date().toISOString();
        let history = currentHistory;
        let passwordChangedAt = entry.passwordChangedAt;
        if (currentSecret !== newPassword) {
          if (currentSecret) {
            history = [
              { value: currentSecret, replacedAt: now },
              ...currentHistory,
            ].slice(0, MAX_HISTORY);
          }
          passwordChangedAt = now;
        }
        const updated: SecretSummary = {
          ...entry,
          updatedAt: now,
          passwordChangedAt,
          historyCount: history.length,
        };
        await saveSecretEntry({ ...updated, secret: newPassword, history });
        setEntries((current) => [
          updated,
          ...current.filter((item) => item.id !== entryId),
        ]);
        const totp = entry.hasTotp ? await loadTotpUri(entryId) : null;
        await syncAutofillEntry(updated, newPassword, totp);
        markBackupDirty();
        await dismissPendingSave(pendingId);
        setStatusMessage({ tone: 'success', text: 'Password updated.' });
        return true;
      } catch (error) {
        warn('Failed to apply pending save', error);
        setStatusMessage({
          tone: 'error',
          text: 'Updating the password failed. Please try again.',
        });
        return false;
      }
    },
    [
      dismissPendingSave,
      ensureAccess,
      ensureIndexLoaded,
      markBackupDirty,
      pendingSaveGone,
      readPendingSavePassword,
      setEntries,
      syncAutofillEntry,
    ],
  );

  const unlockVault = useCallback(async () => {
    if (!supportsAuthRef.current) {
      setSessionLocked(false);
      setStatusMessage({
        tone: 'info',
        text: 'Device authentication is not available on this device, so the vault lock is acting only as a privacy screen.',
      });
      return;
    }

    const didUnlock = await authenticateForAccess('Unlock Secret Vault');
    if (!didUnlock) {
      return;
    }

    setStatusMessage(null);
    unlockedByAuthAtRef.current = Date.now();
    setSessionLocked(false);
    // The return to the foreground usually synced a moment ago; don't do it twice.
    if (
      settingsRef.current.autofillEnabled &&
      Date.now() - lastPasskeySyncAtRef.current > PASSKEY_RESYNC_MS
    ) {
      void syncNativePasskeysRef.current();
    }
  }, [authenticateForAccess, setSessionLocked]);
  unlockVaultRef.current = unlockVault;

  const retryLoad = useCallback(async () => {
    const result = await readIndex();
    applyIndexLoad(result);
    if (!result) {
      setStatusMessage({
        tone: 'error',
        text: "Still couldn't read your vault. Try again in a moment, or restart the app.",
      });
      return;
    }
    setStatusMessage(null);
    if (settingsRef.current.autofillEnabled) {
      void (async () => {
        await syncNativePasskeysRef.current();
        await applyUsageEventsRef.current();
      })();
    }
  }, [applyIndexLoad, readIndex]);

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
          text: "Couldn't save that setting, so it wasn't changed. Please try again.",
        });
        return false;
      }
    },
    [applySettingsState],
  );

  const setAutofillEnabled = useCallback(
    async (enabled: boolean) => {
      if (!enabled) {
        // clear() wipes native passkeys too: store the unsynced ones in the vault first,
        // and stay on if that fails (the sites already accepted those passkeys).
        if (!(await syncNativePasskeysRef.current())) {
          setStatusMessage({
            tone: 'error',
            text: "Could not save your new passkeys to the vault, so autofill stays on. Please try again.",
          });
          return true;
        }
        // Persist "off" BEFORE wiping: a failed save must never leave the setting
        // stored as on with an empty native store (nothing would re-mirror it).
        const previous = settingsRef.current;
        const off = { ...previous, autofillEnabled: false };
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
        applySettingsState({ ...settingsRef.current, autofillEnabled: false });
        return false;
      }

      if (!supportsAuthRef.current || !isAutofillSupported()) {
        setStatusMessage({
          tone: 'error',
          text: !supportsAuthRef.current
            ? 'Autofill needs a device screen lock or biometrics. Set one up first.'
            : 'Autofill is not available on this device or build.',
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
          if (await syncNativePasskeysRef.current()) await clearAutofillCredentials();
        } catch (error) {
          warn('Failed to clear autofill credentials after a failed save', error);
        }
        return false;
      }
      await refreshAutofillStatus();
      const selected = await isAutofillServiceSelected();
      const missed =
        unreadable > 0
          ? ` ${unreadable} ${unreadable === 1 ? 'entry' : 'entries'} couldn't be read and won't autofill.`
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
      ensureIndexLoaded,
      refreshAutofillStatus,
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

  const clearStatusMessage = useCallback(() => setStatusMessage(null), []);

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
  } = autoBackupHook.actions;
  refreshPendingSavesRef.current = refreshPendingSaves;

  const state = useMemo<VaultState>(
    () => ({
      entries,
      isLoading,
      loadError,
      skippedEntryCount,
      sessionLocked,
      lockVersion,
      statusMessage,
      supportsRuntimeDeviceAuth,
      settings,
      autofill,
      hasPendingUndo: undoLabel !== null,
      undoLabel,
      pendingSaves,
      autoBackup,
    }),
    [
      entries,
      isLoading,
      loadError,
      skippedEntryCount,
      sessionLocked,
      lockVersion,
      statusMessage,
      supportsRuntimeDeviceAuth,
      settings,
      autofill,
      undoLabel,
      pendingSaves,
      autoBackup,
    ],
  );

  // Every action is built from refs and stable callbacks, so this object is
  // created once. Listing the callbacks keeps the hooks linter honest.
  const actions = useMemo<VaultActions>(
    () => ({
      clearStatusMessage,
      updateSettings,
      unlockVault,
      lockNow,
      retryLoad,
      saveDraft,
      deleteSecret,
      undoDelete,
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
      exportBackup,
      importBackup,
      discardExportedBackup,
      chooseAutoBackupFolder,
      setAutoBackupPassword,
      setAutoBackupEnabled,
      runAutoBackupNow,
      previewImport,
      commitImport,
      discardImportPreview,
      joinWifiNetwork,
      shareWifiQrImage,
      draftFromPendingSave,
      findPendingSaveMatch,
      applyPendingSaveToEntry,
      dismissPendingSave,
      setAutofillEnabled,
      refreshAutofillStatus,
      openAutofillSettings,
      noteLeavingApp,
      chooseOtherAutofillService,
      releaseAutofillService,
      openBrowserAutofillSettings,
    }),
    [
      clearStatusMessage,
      updateSettings,
      unlockVault,
      lockNow,
      retryLoad,
      saveDraft,
      deleteSecret,
      undoDelete,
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
      exportBackup,
      importBackup,
      discardExportedBackup,
      chooseAutoBackupFolder,
      setAutoBackupPassword,
      setAutoBackupEnabled,
      runAutoBackupNow,
      previewImport,
      commitImport,
      discardImportPreview,
      joinWifiNetwork,
      shareWifiQrImage,
      draftFromPendingSave,
      findPendingSaveMatch,
      applyPendingSaveToEntry,
      dismissPendingSave,
      setAutofillEnabled,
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
