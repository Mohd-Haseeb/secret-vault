import { act, renderHook } from '@testing-library/react-native';
import { useBackupPasswordForm } from '../src/components/app/useBackupPasswordForm';
import { vaultMock } from './support/vaultMock';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

describe('useBackupPasswordForm', () => {
  beforeEach(() => vaultMock.reset());

  it('shows the length error only after blur or once Confirm has text', () => {
    const { result } = renderHook(() => useBackupPasswordForm());
    act(() => result.current.setPw('short'));
    expect(result.current.pwError).toBeNull();
    act(() => result.current.onPwBlur());
    expect(result.current.pwError).toBe('Use at least 10 characters.');
    act(() => result.current.clear());
    act(() => result.current.setPw('short'));
    act(() => result.current.setConfirm('s'));
    expect(result.current.pwError).toBe('Use at least 10 characters.');
  });

  it('shows a mismatch only when Confirm can no longer be a prefix', () => {
    const { result } = renderHook(() => useBackupPasswordForm());
    act(() => result.current.setPw('a-long-passphrase'));
    act(() => result.current.setConfirm('a-lo'));
    expect(result.current.confirmError).toBeNull();
    act(() => result.current.setConfirm('a-xx'));
    expect(result.current.confirmError).toBe('Passwords don’t match.');
    expect(result.current.valid).toBe(false);
    act(() => result.current.setConfirm('a-long-passphrase'));
    expect(result.current.valid).toBe(true);
  });

  it('clears on lock', () => {
    const { result } = renderHook(() => useBackupPasswordForm());
    act(() => result.current.setPw('a-long-passphrase'));
    act(() => vaultMock.set({ lockVersion: 5 }));
    expect(result.current.pw).toBe('');
  });
});
