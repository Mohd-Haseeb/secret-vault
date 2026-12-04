import { useCallback, useEffect, useRef, useState } from 'react';
import { MIN_BACKUP_PASSWORD_LENGTH } from '../../backup/constants';
import { useVaultState } from '../../vault/VaultProvider';

/**
 * Backup password + confirm fields with the shared validation rules: the length error shows
 * after the first field is left (or once Confirm has text), the mismatch error once Confirm
 * can no longer be a prefix of the password. Typed values are dropped on lock, like every
 * other secret input.
 */
export function useBackupPasswordForm() {
  const lockVersion = useVaultState((s) => s.lockVersion);
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pwBlurred, setPwBlurred] = useState(false);

  const clear = useCallback(() => {
    setPw('');
    setConfirm('');
    setPwBlurred(false);
  }, []);

  const isFirstLockRender = useRef(true);
  useEffect(() => {
    if (isFirstLockRender.current) {
      isFirstLockRender.current = false;
      return;
    }
    clear();
  }, [lockVersion, clear]);

  const tooShort = pw.length > 0 && pw.length < MIN_BACKUP_PASSWORD_LENGTH;
  const pwError =
    tooShort && (pwBlurred || confirm.length > 0)
      ? `Use at least ${MIN_BACKUP_PASSWORD_LENGTH} characters.`
      : null;
  const confirmError =
    confirm.length > 0 && confirm !== pw && (confirm.length >= pw.length || !pw.startsWith(confirm))
      ? 'Passwords don’t match.'
      : null;
  const valid = pw.length >= MIN_BACKUP_PASSWORD_LENGTH && pw === confirm;

  return {
    pw,
    confirm,
    setPw,
    setConfirm,
    onPwBlur: useCallback(() => setPwBlurred(true), []),
    clear,
    pwError,
    confirmError,
    valid,
  };
}
