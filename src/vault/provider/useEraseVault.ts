import { reloadAppAsync } from 'expo';
import { type MutableRefObject, useCallback } from 'react';
import { cancelReminders, clearAutofillCredentials } from '../../../modules/vault-autofill';
import { eraseVaultStorage } from '../../storage/eraseVault';
import { deleteBiometricToken, deleteGateRecord } from '../../storage/vaultGateStorage';
import type { StatusMessage, VaultGateStatus } from '../../types';
import { warn } from './helpers';

/**
 * "Erase this vault" on the iPhone lock screen, for a forgotten vault password: the Keychain
 * outlives the app, so reinstalling would only ask for that password again. Only while
 * `eraseOffered`, and only for someone who passes the phone's own prompt.
 */
export function useEraseVault({
  sessionLockedRef,
  gateRef,
  setStatusMessage,
  authenticateDevice,
}: {
  sessionLockedRef: MutableRefObject<boolean>;
  gateRef: MutableRefObject<VaultGateStatus>;
  setStatusMessage: (message: StatusMessage | null) => void;
  authenticateDevice: (promptMessage: string) => Promise<boolean>;
}) {
  return useCallback(async (): Promise<boolean> => {
    const allowed = () => sessionLockedRef.current && gateRef.current.eraseOffered;
    if (!allowed() || !(await authenticateDevice('Erase this vault')) || !allowed()) return false;
    try {
      await clearAutofillCredentials();
      await cancelReminders();
      await eraseVaultStorage();
      // The password goes last: stopped halfway, what is left stays locked and this can run again.
      await deleteBiometricToken();
      await deleteGateRecord();
    } catch (error) {
      warn('Failed to erase the vault', error);
      setStatusMessage({
        tone: 'error',
        text: 'Not everything could be erased, so the vault stays locked. Please try again.',
      });
      return false;
    }
    try {
      // Starts over with nothing in memory either.
      await reloadAppAsync('Vault erased');
    } catch (error) {
      warn('Failed to restart after erasing', error);
      setStatusMessage({
        tone: 'info',
        text: 'Your vault was erased. Close and reopen Secret Vault to start again.',
      });
    }
    return true;
  }, [authenticateDevice, gateRef, sessionLockedRef, setStatusMessage]);
}
