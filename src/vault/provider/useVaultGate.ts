import { MutableRefObject, useCallback, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { setNativeVaultGate } from '../../../modules/vault-autofill';
import { monotonicMs } from '../../../modules/vault-autofill/clock';
import {
  canUseStrongBiometrics,
  deleteBiometricToken,
  deleteGateRecord,
  loadGateFailures,
  loadGateRecord,
  readBiometricToken,
  saveBiometricToken,
  saveGateFailures,
  saveGateRecord,
} from '../../storage/vaultGateStorage';
import type {
  StatusMessage,
  VaultGateStatus,
  VaultPasswordRequest,
  VaultPasswordResult,
} from '../../types';
import {
  createBiometricToken,
  createGateRecord,
  hashBiometricToken,
  MIN_VAULT_PASSWORD_LENGTH,
  penaltyMs,
  sameText,
  type VaultGateRecord,
  verifyGatePassword,
} from '../vaultGateLogic';
import { warn } from './helpers';

const REFUSED: VaultPasswordResult = { ok: false, waitMs: 0 };
const ACCEPTED: VaultPasswordResult = { ok: true, waitMs: 0 };

/** Wrong tries in a row before the iPhone lock screen offers to erase the vault. */
const ERASE_AFTER_FAILURES = 5;

export type BiometricOutcome = 'ok' | 'cancelled' | 'changed' | 'unavailable';

/**
 * The optional vault password (docs/VAULT_PASSWORD.md): its state, wrong-try waits, biometrics
 * bound to the enrolled fingerprints, and the prompt an action waits on. The provider decides
 * when to use it; every failure here means "not authenticated".
 */
export function useVaultGate({
  sessionLockedRef,
  deviceAuthRef,
  setStatusMessage,
  authenticateDevice,
  runSystemPrompt,
  onChange,
}: {
  sessionLockedRef: MutableRefObject<boolean>;
  deviceAuthRef: MutableRefObject<boolean>;
  setStatusMessage: (message: StatusMessage | null) => void;
  /** The phone's own prompt (biometrics or screen lock), for setting the first password. */
  authenticateDevice: (promptMessage: string) => Promise<boolean>;
  /** Runs a system prompt with the provider's lock bookkeeping. */
  runSystemPrompt: <T>(prompt: () => Promise<T>) => Promise<T>;
  /** The password was set, removed, loaded or couldn't be read: "can the vault lock?" may differ. */
  onChange: (status: VaultGateStatus) => void;
}) {
  const [vaultGate, setVaultGate] = useState<VaultGateStatus>({
    password: 'off',
    biometrics: 'off',
    biometricsAvailable: false,
    eraseOffered: false,
  });
  const [passwordRequest, setPasswordRequest] = useState<VaultPasswordRequest | null>(null);
  const gateRef = useRef(vaultGate);
  const recordRef = useRef<VaultGateRecord | null>(null);
  const failuresRef = useRef(0);
  /** When the current wait started. A new process starts it again (monotonic clocks reset). */
  const waitFromRef = useRef(0);
  const checkingRef = useRef(false);
  const requestRef = useRef<{ id: number; resolve: (ok: boolean) => void } | null>(null);
  const requestIdRef = useRef(0);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const publish = useCallback((patch: Partial<VaultGateStatus>) => {
    const next = { ...gateRef.current, ...patch, biometricsAvailable: canUseStrongBiometrics() };
    next.eraseOffered =
      Platform.OS === 'ios' &&
      (next.password === 'unreadable' ||
        (next.password === 'on' && failuresRef.current >= ERASE_AFTER_FAILURES));
    gateRef.current = next;
    setVaultGate(next);
    onChangeRef.current(next);
  }, []);

  const applyRecord = useCallback(
    (record: VaultGateRecord | null) => {
      recordRef.current = record;
      publish({ password: record ? 'on' : 'off', biometrics: record?.bio ? 'on' : 'off' });
    },
    [publish],
  );

  /** Reads the stored record. On failure the vault must stay locked (`unreadable`). */
  const loadGate = useCallback(async () => {
    try {
      const [record, failures] = await Promise.all([loadGateRecord(), loadGateFailures()]);
      failuresRef.current = failures;
      waitFromRef.current = monotonicMs();
      applyRecord(record);
      // Autofill keeps its own copy. Sent on every load, so an interrupted change is repaired;
      // 'keep' never re-creates its biometric key (that would trust fingerprints added since).
      // Its failure says nothing about the record, so it must not count as unreadable.
      void (async () => {
        try {
          await setNativeVaultGate(record, record?.bio ? 'keep' : 'off');
        } catch (error) {
          warn('Failed to update the autofill vault password', error);
        }
      })();
    } catch (error) {
      warn('Failed to read the vault password record', error);
      recordRef.current = null;
      publish({ password: 'unreadable', biometrics: 'off' });
    }
  }, [applyRecord, publish]);

  const remainingWait = useCallback(
    () => Math.max(0, penaltyMs(failuresRef.current) - (monotonicMs() - waitFromRef.current)),
    [],
  );

  const checkPassword = useCallback(
    async (password: string): Promise<VaultPasswordResult> => {
      const record = recordRef.current;
      if (!record || checkingRef.current) return REFUSED;
      const wait = remainingWait();
      if (wait > 0) return { ok: false, waitMs: wait };
      checkingRef.current = true;
      try {
        // Counted before the check, so killing the app mid-check doesn't save a try.
        const failures = failuresRef.current + 1;
        await saveGateFailures(failures);
        failuresRef.current = failures;
        if (!(await verifyGatePassword(record, password))) {
          waitFromRef.current = monotonicMs();
          if (failures >= ERASE_AFTER_FAILURES) publish({});
          return { ok: false, waitMs: remainingWait() };
        }
        failuresRef.current = 0;
        if (gateRef.current.eraseOffered) publish({});
        await saveGateFailures(0).catch((error: unknown) =>
          warn('Failed to reset the wrong-password count', error),
        );
        return ACCEPTED;
      } catch (error) {
        warn('Failed to check the vault password', error);
        setStatusMessage({
          tone: 'error',
          text: 'Couldn’t check your vault password. Please try again.',
        });
        return REFUSED;
      } finally {
        checkingRef.current = false;
      }
    },
    [publish, remainingWait, setStatusMessage],
  );

  const authenticateBiometric = useCallback(
    async (promptMessage: string): Promise<BiometricOutcome> => {
      const expected = recordRef.current?.bio;
      if (!expected) return 'unavailable';
      if (gateRef.current.biometrics === 'changed') return 'changed';
      if (!canUseStrongBiometrics()) return 'unavailable';
      let token: string | null;
      try {
        token = await runSystemPrompt(() => readBiometricToken(promptMessage));
      } catch {
        // Cancelled, or too many failed scans: the password is always there.
        return 'cancelled';
      }
      if (token !== null && sameText(hashBiometricToken(token), expected)) return 'ok';
      publish({ biometrics: 'changed' });
      return 'changed';
    },
    [publish, runSystemPrompt],
  );

  const settleRequest = useCallback((ok: boolean) => {
    const pending = requestRef.current;
    requestRef.current = null;
    setPasswordRequest(null);
    pending?.resolve(ok);
  }, []);

  /** Shows the password prompt over the app and waits. False when closed or the vault locks. */
  const requestPassword = useCallback(
    (message: string): Promise<boolean> => {
      if (sessionLockedRef.current) return Promise.resolve(false);
      settleRequest(false);
      return new Promise<boolean>((resolve) => {
        const id = ++requestIdRef.current;
        requestRef.current = { id, resolve };
        setPasswordRequest({ id, message });
      });
    },
    [sessionLockedRef, settleRequest],
  );

  const cancelPasswordRequest = useCallback(() => settleRequest(false), [settleRequest]);

  /** Checks a typed password and, when it is right, lets the waiting action continue. */
  const answerPasswordRequest = useCallback(
    async (password: string): Promise<VaultPasswordResult> => {
      const id = requestRef.current?.id;
      const result = await checkPassword(password);
      if (result.ok && id !== undefined && requestRef.current?.id === id) settleRequest(true);
      return result;
    },
    [checkPassword, settleRequest],
  );

  const failed = useCallback(
    (text: string): VaultPasswordResult => {
      setStatusMessage({ tone: 'error', text });
      return REFUSED;
    },
    [setStatusMessage],
  );

  /**
   * Updates autofill's copy after the app's own record is stored. The change has been made by
   * then, so trouble here is a warning: "it failed" would leave the user trusting the old password.
   */
  const syncAutofillGate = useCallback(
    async (
      record: VaultGateRecord | null,
      biometrics: 'keep' | 'create' | 'off',
      warning: string,
    ): Promise<VaultPasswordResult> => {
      try {
        await setNativeVaultGate(record, biometrics);
        return ACCEPTED;
      } catch (error) {
        warn('Failed to update the autofill vault password', error);
        return { ...ACCEPTED, warning };
      }
    },
    [],
  );

  const setVaultPassword = useCallback(
    async (next: string, current?: string): Promise<VaultPasswordResult> => {
      if (gateRef.current.password === 'unreadable') {
        return failed('Your vault password couldn’t be read. Restart the app and try again.');
      }
      if (next.length < MIN_VAULT_PASSWORD_LENGTH) {
        return failed(`Use at least ${MIN_VAULT_PASSWORD_LENGTH} characters.`);
      }
      const previous = recordRef.current;
      if (previous) {
        const checked = await checkPassword(current ?? '');
        if (!checked.ok) return checked;
      } else if (deviceAuthRef.current && !(await authenticateDevice('Set a vault password'))) {
        return REFUSED;
      }
      try {
        const record = await createGateRecord(next, previous?.bio ?? null);
        // The app was left and locked while the key was being made: nothing changes.
        if (sessionLockedRef.current) return REFUSED;
        // First password: autofill must refuse the phone's PIN before the app says it's set.
        if (!previous) await setNativeVaultGate(record, 'off');
        await saveGateRecord(record);
        applyRecord(record);
        if (!previous) return ACCEPTED;
        return await syncAutofillGate(
          record,
          'keep',
          'Vault password changed, but autofill still asks for the old one. Close and reopen Secret Vault to update it.',
        );
      } catch (error) {
        warn('Failed to store the vault password', error);
        // Go by what is really stored (this also puts the autofill copy back in step).
        await loadGate();
        return failed('Couldn’t save your vault password. Please try again.');
      }
    },
    [
      applyRecord,
      authenticateDevice,
      checkPassword,
      deviceAuthRef,
      failed,
      loadGate,
      sessionLockedRef,
      syncAutofillGate,
    ],
  );

  const removeVaultPassword = useCallback(
    async (current: string): Promise<VaultPasswordResult> => {
      const checked = await checkPassword(current);
      if (!checked.ok) return checked;
      // The app was left and locked during the check: nothing changes.
      if (sessionLockedRef.current) return REFUSED;
      try {
        await deleteGateRecord();
        applyRecord(null);
        await deleteBiometricToken().catch((error: unknown) =>
          warn('Failed to delete the biometric token', error),
        );
        return await syncAutofillGate(
          null,
          'off',
          'Vault password turned off, but autofill still asks for it. Close and reopen Secret Vault to update it.',
        );
      } catch (error) {
        warn('Failed to remove the vault password', error);
        await loadGate();
        return gateRef.current.password === 'off'
          ? ACCEPTED
          : failed('Couldn’t remove your vault password. Please try again.');
      }
    },
    [applyRecord, checkPassword, failed, loadGate, sessionLockedRef, syncAutofillGate],
  );

  const setVaultBiometrics = useCallback(
    async (enabled: boolean, password?: string): Promise<VaultPasswordResult> => {
      const record = recordRef.current;
      if (!record) return REFUSED;
      try {
        if (!enabled) {
          const next = { ...record, bio: null };
          await saveGateRecord(next);
          applyRecord(next);
          await deleteBiometricToken().catch((error: unknown) =>
            warn('Failed to delete the biometric token', error),
          );
          return await syncAutofillGate(
            next,
            'off',
            'Turned off here, but autofill may still accept your fingerprint or face. Close and reopen Secret Vault to update it.',
          );
        }
        if (!canUseStrongBiometrics()) {
          return failed('Set up a fingerprint or face in your phone’s settings first.');
        }
        const checked = await checkPassword(password ?? '');
        if (!checked.ok) return checked;
        const token = createBiometricToken();
        try {
          await runSystemPrompt(() => saveBiometricToken(token, 'Use biometrics for Secret Vault'));
        } catch {
          return failed('Biometrics weren’t turned on.');
        }
        if (sessionLockedRef.current) return REFUSED;
        const next = { ...record, bio: hashBiometricToken(token) };
        await saveGateRecord(next);
        applyRecord(next);
        return await syncAutofillGate(
          next,
          'create',
          'Fingerprint or face unlock is on, but autofill will still ask for your password.',
        );
      } catch (error) {
        warn('Failed to change vault biometrics', error);
        await loadGate();
        return failed('Couldn’t change that setting. Please try again.');
      }
    },
    [
      applyRecord,
      checkPassword,
      failed,
      loadGate,
      runSystemPrompt,
      sessionLockedRef,
      syncAutofillGate,
    ],
  );

  return useMemo(
    () => ({
      vaultGate,
      passwordRequest,
      gateRef,
      loadGate,
      authenticateBiometric,
      requestPassword,
      cancelPasswordRequest,
      checkPassword,
      answerPasswordRequest,
      setVaultPassword,
      removeVaultPassword,
      setVaultBiometrics,
    }),
    [
      vaultGate,
      passwordRequest,
      loadGate,
      authenticateBiometric,
      requestPassword,
      cancelPasswordRequest,
      checkPassword,
      answerPasswordRequest,
      setVaultPassword,
      removeVaultPassword,
      setVaultBiometrics,
    ],
  );
}
