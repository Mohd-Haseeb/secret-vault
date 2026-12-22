import Constants from 'expo-constants';
import { MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MIN_BACKUP_PASSWORD_LENGTH } from '../backup/constants';
import { loadAutoBackupKeyRecord } from '../storage/autoBackupStorage';
import { loadHandledChangeIds } from '../storage/handledChangesStorage';
import { setUiNumber } from '../storage/uiPrefs';
import { AutoBackupStatus, SecretSummary, StatusMessage, VaultSettings } from '../types';
import { AutoBackupController, emptyAutoBackupStatus } from './autoBackupController';
import { autoBackupRunMessage } from './autoBackupText';
import { readEntriesForBackup } from './backupRead';
import type { VaultActions } from './contract';

import type * as FileModule from '../backup/backupFile';
import type * as VerifyModule from '../backup/verify';

type Args = {
  entriesRef: MutableRefObject<SecretSummary[]>;
  sessionLockedRef: MutableRefObject<boolean>;
  /**
   * True while backups must not run even though the vault is unlocked (the
   * index couldn't be read: a backup of the partial list would rotate good
   * backups out).
   */
  isBlocked?: () => boolean;
  settingsRef: MutableRefObject<VaultSettings>;
  isLoading: boolean;
  sessionLocked: boolean;
  autoBackupEnabled: boolean;
  ensureStrongAccess: (promptMessage: string) => Promise<boolean>;
  /** Resolves false when the settings couldn't be saved (and were rolled back). */
  updateSettings: (patch: Partial<VaultSettings>) => Promise<boolean>;
  setStatusMessage: (message: StatusMessage | null) => void;
  /** Called just before the system folder picker opens (lock grace on return). */
  onLeaveApp?: () => void;
};

export type AutoBackupActions = Pick<
  VaultActions,
  | 'chooseAutoBackupFolder'
  | 'setAutoBackupPassword'
  | 'setAutoBackupEnabled'
  | 'runAutoBackupNow'
  | 'checkAutoBackupPassword'
  | 'verifyBackupFile'
>;

/** Wires the AutoBackupController into VaultProvider (state, actions, lifecycle). */
export function useAutoBackup(args: Args): {
  status: AutoBackupStatus;
  markDirty: () => void;
  onAppStateChange: (next: 'active' | 'inactive' | 'background' | string) => void;
  actions: AutoBackupActions;
} {
  const [status, setStatus] = useState<AutoBackupStatus>(emptyAutoBackupStatus);
  const argsRef = useRef(args);
  argsRef.current = args;

  const controllerRef = useRef<AutoBackupController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = new AutoBackupController({
      isEnabled: () => argsRef.current.settingsRef.current.autoBackupEnabled === true,
      isLocked: () =>
        argsRef.current.sessionLockedRef.current || argsRef.current.isBlocked?.() === true,
      readEntries: () => readEntriesForBackup(argsRef.current.entriesRef.current),
      appVersion: Constants.expoConfig?.version ?? 'unknown',
      readHandledChanges: () => loadHandledChangeIds(),
      // The controller already skips unchanged statuses; this guards the rest.
      onChange: (next) => setStatus((prev) => (shallowEqualStatus(prev, next) ? prev : next)),
    });
  }
  const controller = controllerRef.current;
  const checkingRef = useRef(false);

  useEffect(() => {
    if (args.isLoading) return;
    void controller.init();
  }, [args.isLoading, controller]);

  useEffect(() => {
    if (!args.isLoading) controller.notifyEnabledChanged();
  }, [args.autoBackupEnabled, args.isLoading, controller]);

  useEffect(() => {
    if (!args.isLoading && !args.sessionLocked) controller.notifyUnlocked();
  }, [args.isLoading, args.sessionLocked, controller]);

  useEffect(() => () => controller.dispose(), [controller]);

  const markDirty = useCallback(() => controller.markDirty(), [controller]);

  const onAppStateChange = useCallback(
    (next: string) => {
      if (next === 'active') controller.notifyForeground();
      else controller.notifyBackground();
    },
    [controller],
  );

  const actions = useMemo<AutoBackupActions>(
    () => ({
      chooseAutoBackupFolder: () => {
        argsRef.current.onLeaveApp?.();
        return controller.chooseFolder();
      },

      setAutoBackupPassword: async (password) => {
        const a = argsRef.current;
        if (password.length < MIN_BACKUP_PASSWORD_LENGTH) {
          a.setStatusMessage({
            tone: 'error',
            text: `Use a backup password of at least ${MIN_BACKUP_PASSWORD_LENGTH} characters.`,
          });
          return false;
        }
        // Like manual export: the stored key opens every secret, so confirm it's the owner.
        if (!(await a.ensureStrongAccess('Authenticate to set up automatic backups'))) {
          return false;
        }
        if (!(await controller.setPassword(password))) {
          a.setStatusMessage({
            tone: 'error',
            text: 'Could not store the backup key. Please try again.',
          });
          return false;
        }
        void setUiNumber('backupPasswordCheckedAt', Date.now());
        // A password only makes sense while backups are on.
        if (!a.settingsRef.current.autoBackupEnabled) {
          return a.updateSettings({ autoBackupEnabled: true });
        }
        return true;
      },

      setAutoBackupEnabled: async (enabled) => {
        const a = argsRef.current;
        if (enabled) {
          await a.updateSettings({ autoBackupEnabled: true });
          return;
        }
        if (!(await controller.disable())) {
          a.setStatusMessage({
            tone: 'error',
            text: 'Could not turn off backups. Please try again.',
          });
          return;
        }
        await a.updateSettings({ autoBackupEnabled: false });
      },

      checkAutoBackupPassword: async (password) => {
        // One check at a time: the derivation is slow on purpose.
        if (checkingRef.current) return null;
        checkingRef.current = true;
        try {
          const record = await loadAutoBackupKeyRecord();
          if (!record) return null;
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { checkBackupPassword } = require('../backup/verify') as typeof VerifyModule;
          const ok = await checkBackupPassword(password, record);
          if (ok) void setUiNumber('backupPasswordCheckedAt', Date.now());
          return ok;
        } catch (error) {
          console.warn('Backup password check failed', error);
          return null;
        } finally {
          checkingRef.current = false;
        }
      },

      verifyBackupFile: async (fileUri, password) => {
        try {
          /* eslint-disable @typescript-eslint/no-require-imports */
          const { readBackupFile } = require('../backup/backupFile') as typeof FileModule;
          const { verifyBackupText } = require('../backup/verify') as typeof VerifyModule;
          /* eslint-enable @typescript-eslint/no-require-imports */
          return await verifyBackupText(await readBackupFile(fileUri), password);
        } catch (error) {
          console.warn('Backup file verification failed', error);
          return { ok: false, reason: 'invalid-format' };
        }
      },

      runAutoBackupNow: async () => {
        const a = argsRef.current;
        const result = await controller.runDetailed();
        const message = autoBackupRunMessage(result, controller.getStatus().lastError);
        if (message) a.setStatusMessage(message);
        // An empty vault is not a failure: there was simply nothing to write.
        return result !== 'failed';
      },
    }),
    [controller],
  );

  return { status, markDirty, onAppStateChange, actions };
}

function shallowEqualStatus(a: AutoBackupStatus, b: AutoBackupStatus): boolean {
  for (const key of Object.keys(b) as (keyof AutoBackupStatus)[]) {
    if (a[key] !== b[key]) return false;
  }
  return Object.keys(a).length === Object.keys(b).length;
}
