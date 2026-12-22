import { useCallback, useEffect, useRef, useState } from 'react';
import { monotonicMs } from '../../../modules/vault-autofill/clock';
import type { VaultPasswordResult } from '../../types';
import { useVaultState } from '../../vault/VaultProvider';
import { haptics } from '../ui';

function waitText(seconds: number): string {
  const time =
    seconds >= 60 ? `${Math.ceil(seconds / 60)} min` : `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
  return `Too many wrong tries. Try again in ${time}.`;
}

/**
 * State for one "type your vault password" field: the value (dropped on lock and after every
 * try), the busy flag, and the wrong-password or wait message with its countdown.
 */
export function useVaultPasswordEntry(
  submit: (password: string) => Promise<VaultPasswordResult>,
  onAccepted?: (result: VaultPasswordResult) => void,
) {
  const lockVersion = useVaultState((s) => s.lockVersion);
  const [value, setValueState] = useState('');
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState(false);
  const [waitSeconds, setWaitSeconds] = useState(0);
  const waitEndsRef = useRef(0);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const reset = useCallback(() => {
    setValueState('');
    setWrong(false);
  }, []);
  useEffect(() => reset(), [lockVersion, reset]);

  // The provider enforces the wait; this only counts it down, from the clock (not by ticks): the
  // screen may have been off meanwhile.
  const waiting = waitSeconds > 0;
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(() => setWaitSeconds(Math.max(0, Math.ceil((waitEndsRef.current - monotonicMs()) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [waiting]);

  const setValue = useCallback((next: string) => {
    setValueState(next);
    setWrong(false);
  }, []);

  const onSubmit = useCallback(async () => {
    if (busyRef.current || waiting || value.length === 0) return;
    busyRef.current = true;
    setBusy(true);
    setWrong(false);
    const result: VaultPasswordResult = await submit(value).catch(() => ({ ok: false, waitMs: 0 }));
    busyRef.current = false;
    if (!mountedRef.current) return;
    setBusy(false);
    setValueState('');
    if (result.ok) {
      setWaitSeconds(0);
      onAccepted?.(result);
      return;
    }
    haptics.warning();
    waitEndsRef.current = monotonicMs() + result.waitMs;
    setWaitSeconds(Math.ceil(result.waitMs / 1000));
    setWrong(true);
  }, [onAccepted, submit, value, waiting]);

  const error = waiting
    ? waitText(waitSeconds)
    : wrong
      ? 'That password isn’t right. Try again.'
      : null;

  return { value, setValue, busy, waiting, error, onSubmit, reset };
}
