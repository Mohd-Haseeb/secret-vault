import { act, configure, render, waitFor } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import React from 'react';
import { AppState, AppStateStatus } from 'react-native';
import { useVault, VaultProvider } from '../src/vault/VaultProvider';
import {
  createGateRecord,
  parseGateRecord,
  penaltyMs,
  verifyGatePassword,
} from '../src/vault/vaultGateLogic';
import { createEmptyDraft } from '../src/vault/vaultHelpers';
import { resetIndexCacheForTests } from '../src/storage/vaultStorage';

// Suites run in parallel; the default second is too short on a busy machine.
configure({ asyncUtilTimeout: 5000 });

const mockItems = new Map<string, string>();
/** What the OS does with the biometric item: hand it over, or drop it after an enrolment change. */
const mockBio = { available: true, read: 'ok' as 'ok' | 'cancel' | 'changed', writeFails: false };
const mockFail = { gateRead: false, native: false, erase: '' };
const mockGateCalls: unknown[][] = [];
const mockReload = jest.fn(async () => undefined);
let mockDerivePause: Promise<void> | null = null;

jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: () => mockBio.available,
  getItemAsync: async (key: string, options?: { requireAuthentication?: boolean }) => {
    if (key === 'local-secret-vault.gate' && mockFail.gateRead) throw new Error('keystore busy');
    if (options?.requireAuthentication) {
      if (mockBio.read === 'cancel') throw new Error('User canceled the authentication');
      if (mockBio.read === 'changed') return null;
    }
    return mockItems.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string, options?: { requireAuthentication?: boolean }) => {
    if (options?.requireAuthentication && mockBio.writeFails) throw new Error('canceled');
    mockItems.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    if (key === mockFail.erase) throw new Error('keychain busy');
    mockItems.delete(key);
  },
}));

jest.mock('../modules/vault-autofill', () => {
  const actual = jest.requireActual('../modules/vault-autofill');
  const crypto = jest.requireActual('crypto');
  return {
    ...actual,
    // Same algorithm, far fewer iterations: these tests are about the rules around it.
    deriveKeyPbkdf2Native: async (password: string, salt: string) => {
      if (mockDerivePause) await mockDerivePause;
      return crypto
        .pbkdf2Sync(password, Buffer.from(salt, 'base64'), 10, 32, 'sha256')
        .toString('base64');
    },
    setNativeVaultGate: async (...args: unknown[]) => {
      if (mockFail.native) throw new Error('keystore busy');
      mockGateCalls.push(args);
    },
  };
});

jest.mock('expo', () => {
  const actual = jest.requireActual('expo');
  return new Proxy(actual, {
    get: (target, name) => (name === 'reloadAppAsync' ? mockReload : target[name]),
  });
});

jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1 },
  authenticateAsync: jest.fn(),
  getEnrolledLevelAsync: jest.fn(),
  hasHardwareAsync: jest.fn(),
}));

const localAuth = LocalAuthentication as jest.Mocked<typeof LocalAuthentication>;
const PASSWORD = 'correct horse';

let vault: ReturnType<typeof useVault> | null = null;
let appState: ((state: AppStateStatus) => void) | null = null;
let clock = 1_000_000;
let mounted: ReturnType<typeof render> | null = null;

function Harness() {
  vault = useVault();
  return null;
}

/** A cold start: a new provider over the same storage. */
async function launch({ deviceAuth = true } = {}) {
  mounted?.unmount();
  localAuth.hasHardwareAsync.mockResolvedValue(deviceAuth);
  localAuth.getEnrolledLevelAsync.mockResolvedValue(deviceAuth ? 1 : 0);
  mounted = render(
    <VaultProvider>
      <Harness />
    </VaultProvider>,
  );
  await waitFor(() => expect(vault?.isLoading).toBe(false));
  await act(async () => undefined);
}

async function setPassword(password = PASSWORD) {
  await act(async () => {
    expect((await vault!.setVaultPassword(password)).ok).toBe(true);
  });
}

async function submit(password: string) {
  let result = { ok: false, waitMs: 0 };
  await act(async () => {
    result = await vault!.submitVaultPassword(password);
  });
  return result;
}

beforeEach(() => {
  mockItems.clear();
  resetIndexCacheForTests();
  mockGateCalls.length = 0;
  Object.assign(mockBio, { available: true, read: 'ok', writeFails: false });
  Object.assign(mockFail, { gateRead: false, native: false, erase: '' });
  mockReload.mockClear();
  mockDerivePause = null;
  clock = 1_000_000;
  jest.spyOn(performance, 'now').mockImplementation(() => clock);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appState = listener as (state: AppStateStatus) => void;
    return { remove: jest.fn() } as never;
  });
  AppState.currentState = 'active';
  localAuth.authenticateAsync.mockReset();
  localAuth.authenticateAsync.mockResolvedValue({ success: true } as never);
});

afterEach(() => {
  mounted?.unmount();
  mounted = null;
  vault = null;
  jest.restoreAllMocks();
});

describe('unlocking', () => {
  it('needs device auth to set the first password, then stops accepting the phone’s PIN', async () => {
    await launch();
    localAuth.authenticateAsync.mockResolvedValueOnce({ success: false, error: 'user_cancel' } as never);
    await act(async () => {
      expect((await vault!.setVaultPassword(PASSWORD)).ok).toBe(false);
    });
    expect(vault!.vaultGate.password).toBe('off');

    await setPassword();
    expect(vault!.vaultGate).toMatchObject({ password: 'on', biometrics: 'off' });
    expect([...mockItems.values()].join()).not.toContain(PASSWORD);

    localAuth.authenticateAsync.mockClear();
    act(() => vault!.lockNow());
    await act(async () => vault!.unlockVault());
    expect(vault!.sessionLocked).toBe(true);
    expect(localAuth.authenticateAsync).not.toHaveBeenCalled();

    expect((await submit('nope nope')).ok).toBe(false);
    expect(vault!.sessionLocked).toBe(true);
    expect((await submit(PASSWORD)).ok).toBe(true);
    expect(vault!.sessionLocked).toBe(false);
  });

  it('starts locked after a restart, with or without a phone lock', async () => {
    await launch();
    await setPassword();
    localAuth.authenticateAsync.mockClear();
    await launch({ deviceAuth: false });
    expect(vault!.sessionLocked).toBe(true);
    expect(vault!.supportsRuntimeDeviceAuth).toBe(true);
    await act(async () => vault!.unlockVault());
    expect(vault!.sessionLocked).toBe(true);
    await launch();
    expect(vault!.sessionLocked).toBe(true);
    expect(localAuth.authenticateAsync).not.toHaveBeenCalled();
  });

  it('stays locked while the record can’t be read or is damaged', async () => {
    await launch();
    await setPassword();
    mockFail.gateRead = true;
    await launch();
    expect(vault!.vaultGate.password).toBe('unreadable');
    await act(async () => vault!.unlockVault());
    expect(vault!.sessionLocked).toBe(true);
    expect((await submit(PASSWORD)).ok).toBe(false);

    mockFail.gateRead = false;
    await act(async () => vault!.unlockVault());
    expect(vault!.vaultGate.password).toBe('on');
    expect(vault!.sessionLocked).toBe(true);
    expect((await submit(PASSWORD)).ok).toBe(true);

    mockItems.set('local-secret-vault.gate', '{"v":1}');
    await launch();
    expect(vault!.vaultGate.password).toBe('unreadable');
    expect(vault!.sessionLocked).toBe(true);
  });

  it('doesn’t open if the app was left while the password was being checked', async () => {
    await launch();
    await setPassword();
    act(() => vault!.lockNow());
    let resume: () => void = () => undefined;
    mockDerivePause = new Promise((resolve) => {
      resume = resolve;
    });
    let pending: Promise<unknown> = Promise.resolve();
    act(() => {
      pending = vault!.submitVaultPassword(PASSWORD);
    });
    await act(async () => {
      AppState.currentState = 'background';
      appState!('background');
      resume();
      await pending;
    });
    expect(vault!.sessionLocked).toBe(true);
  });
});

describe('wrong tries', () => {
  it('waits after the fifth, whatever the clock says and across restarts', async () => {
    await launch();
    await setPassword();
    act(() => vault!.lockNow());
    for (let i = 0; i < 4; i += 1) expect((await submit('wrong')).waitMs).toBe(0);
    expect((await submit('wrong')).waitMs).toBe(30_000);

    // Moving the phone's date on doesn't help, nor does the right password.
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2030-01-01'));
    expect(await submit(PASSWORD)).toEqual({ ok: false, waitMs: 30_000 });
    clock += 20_000;
    expect((await submit(PASSWORD)).waitMs).toBe(10_000);

    // Restarting starts the current wait again.
    await launch();
    expect(await submit(PASSWORD)).toEqual({ ok: false, waitMs: 30_000 });
    clock += 30_000;
    expect((await submit('wrong')).waitMs).toBe(60_000);
    clock += 60_000;
    expect((await submit(PASSWORD)).ok).toBe(true);
    act(() => vault!.lockNow());
    expect((await submit('wrong')).waitMs).toBe(0);
  });

  it('counts a try before checking it', async () => {
    await launch();
    await setPassword();
    act(() => vault!.lockNow());
    mockDerivePause = new Promise(() => undefined); // the app is killed mid-check
    act(() => void vault!.submitVaultPassword('wrong'));
    await act(async () => undefined);
    expect(mockItems.get('local-secret-vault.gate.failures')).toBe('1');
  });

  it('has growing waits', () => {
    expect([0, 4, 5, 6, 7, 8, 40].map(penaltyMs)).toEqual([
      0, 0, 30_000, 60_000, 300_000, 900_000, 900_000,
    ]);
  });
});

describe('actions while unlocked', () => {
  async function askForStrongAccess() {
    let result: boolean | undefined;
    act(() => {
      void vault!.setAutoBackupPassword('a long backup password').then((ok) => {
        result = ok;
      });
    });
    await waitFor(() => expect(vault!.passwordRequest).not.toBeNull());
    return () => result;
  }

  it('waits for the password; closing the prompt or locking cancels the action', async () => {
    await launch();
    await setPassword();
    localAuth.authenticateAsync.mockClear();

    const closed = await askForStrongAccess();
    await act(async () => vault!.cancelPasswordRequest());
    await waitFor(() => expect(closed()).toBe(false));
    expect(vault!.passwordRequest).toBeNull();

    const lockedOut = await askForStrongAccess();
    await act(async () => vault!.lockNow());
    await waitFor(() => expect(lockedOut()).toBe(false));
    expect(vault!.passwordRequest).toBeNull();
    expect((await submit(PASSWORD)).ok).toBe(true);

    await askForStrongAccess();
    expect((await submit('wrong')).ok).toBe(false);
    expect(vault!.passwordRequest).not.toBeNull();
    expect((await submit(PASSWORD)).ok).toBe(true);
    expect(vault!.passwordRequest).toBeNull();
    expect(localAuth.authenticateAsync).not.toHaveBeenCalled();
  });
});

describe('biometrics', () => {
  async function withBiometrics() {
    await launch();
    await setPassword();
    await act(async () => {
      expect((await vault!.setVaultBiometrics(true, PASSWORD)).ok).toBe(true);
    });
  }

  it('needs the password to turn on, then unlocks without it', async () => {
    await launch();
    await setPassword();
    await act(async () => {
      expect((await vault!.setVaultBiometrics(true, 'wrong')).ok).toBe(false);
    });
    expect(vault!.vaultGate.biometrics).toBe('off');
    await act(async () => {
      expect((await vault!.setVaultBiometrics(true, PASSWORD)).ok).toBe(true);
    });
    expect(mockGateCalls.at(-1)?.[1]).toBe('create');

    act(() => vault!.lockNow());
    await act(async () => vault!.unlockVault());
    expect(vault!.sessionLocked).toBe(false);
  });

  it('stops working when the enrolled fingerprints change, also after a restart', async () => {
    await withBiometrics();
    mockBio.read = 'changed';
    await launch();
    expect(vault!.sessionLocked).toBe(true);
    await waitFor(() => expect(vault!.vaultGate.biometrics).toBe('changed'));
    // Loading must never bind autofill's key to the new fingerprints.
    expect(mockGateCalls.at(-1)?.[1]).toBe('keep');
    expect((await submit(PASSWORD)).ok).toBe(true);
  });

  it('refuses a token that isn’t the one it stored', async () => {
    await withBiometrics();
    mockItems.set('local-secret-vault.gate.bio', 'something else');
    act(() => vault!.lockNow());
    await act(async () => vault!.unlockVault());
    expect(vault!.sessionLocked).toBe(true);
  });

  it('leaves the password field when the prompt is cancelled', async () => {
    await withBiometrics();
    mockBio.read = 'cancel';
    act(() => vault!.lockNow());
    await act(async () => vault!.unlockVault());
    expect(vault!.sessionLocked).toBe(true);
    expect(vault!.vaultGate.biometrics).toBe('on');
  });
});

describe('changing and removing', () => {
  it('needs the current password for both', async () => {
    await launch();
    await setPassword();
    await act(async () => {
      expect((await vault!.setVaultPassword('another one', 'wrong')).ok).toBe(false);
      expect((await vault!.setVaultPassword('another one')).ok).toBe(false);
      expect((await vault!.removeVaultPassword('wrong')).ok).toBe(false);
    });
    await act(async () => {
      expect((await vault!.setVaultPassword('another one', PASSWORD)).ok).toBe(true);
    });
    act(() => vault!.lockNow());
    expect((await submit(PASSWORD)).ok).toBe(false);
    expect((await submit('another one')).ok).toBe(true);

    await act(async () => {
      expect((await vault!.removeVaultPassword('another one')).ok).toBe(true);
    });
    expect(vault!.vaultGate.password).toBe('off');
    expect(mockGateCalls.at(-1)).toEqual([null, 'off']);
    expect([...mockItems.keys()].filter((key) => key.includes('.gate'))).toEqual([]);

    act(() => vault!.lockNow());
    localAuth.authenticateAsync.mockClear();
    await act(async () => vault!.unlockVault());
    expect(localAuth.authenticateAsync).toHaveBeenCalledTimes(1);
    expect(vault!.sessionLocked).toBe(false);
  });

  it('refuses a short password', async () => {
    await launch();
    await act(async () => {
      expect((await vault!.setVaultPassword('12345')).ok).toBe(false);
    });
    expect(vault!.vaultGate.password).toBe('off');
  });
});

describe('when only autofill’s copy fails', () => {
  it('says the change was made, with a warning', async () => {
    await launch();
    await setPassword();
    mockFail.native = true;
    let result = await act(async () => vault!.setVaultPassword('another one', PASSWORD));
    expect(result).toMatchObject({ ok: true, warning: expect.stringContaining('still asks for the old one') });
    act(() => vault!.lockNow());
    expect((await submit('another one')).ok).toBe(true);

    result = await act(async () => vault!.setVaultBiometrics(true, 'another one'));
    expect(result).toMatchObject({ ok: true, warning: expect.stringContaining('will still ask') });
    expect(vault!.vaultGate.biometrics).toBe('on');
    result = await act(async () => vault!.setVaultBiometrics(false));
    expect(result.warning).toContain('may still accept');
    result = await act(async () => vault!.removeVaultPassword('another one'));
    expect(result).toMatchObject({ ok: true, warning: expect.stringContaining('still asks for it') });
    expect(vault!.vaultGate.password).toBe('off');
  });

  it('sets no first password that autofill wouldn’t ask for', async () => {
    await launch();
    mockFail.native = true;
    const result = await act(async () => vault!.setVaultPassword(PASSWORD));
    expect(result.ok).toBe(false);
    expect(vault!.vaultGate.password).toBe('off');
  });
});

describe('a cancelled Face ID prompt on iPhone', () => {
  /** Starts an action, cancels Face ID while the app is `inactive`, then moves the app on. */
  async function cancelThen(next: AppStateStatus | null) {
    await launch();
    await setPassword();
    await act(async () => {
      await vault!.setVaultBiometrics(true, PASSWORD);
    });
    const listeners = new Set<(state: AppStateStatus) => void>(appState ? [appState] : []);
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      const added = listener as (state: AppStateStatus) => void;
      listeners.add(added);
      return { remove: () => listeners.delete(added) } as never;
    });
    mockBio.read = 'cancel';
    AppState.currentState = 'inactive';
    await act(async () => {
      void vault!.setAutoBackupPassword('a long backup password');
    });
    if (next) {
      await act(async () => {
        AppState.currentState = next;
        [...listeners].forEach((listener) => listener(next));
      });
    }
  }

  it('asks for the password once the app is active again', async () => {
    await cancelThen('active');
    await waitFor(() => expect(vault!.passwordRequest).not.toBeNull());
    expect(vault!.sessionLocked).toBe(false);
  });

  it.each(['background', null] as const)('locks when the user left (%s)', async (next) => {
    await cancelThen(next);
    await waitFor(() => expect(vault!.sessionLocked).toBe(true));
    expect(vault!.passwordRequest).toBeNull();
  });
});

describe('on iPhone', () => {
  it('turns AutoFill off at launch if that was missed when the password was set', async () => {
    await launch();
    await setPassword();
    await act(async () => {
      await vault!.updateSettings({ autofillEnabled: true });
    });
    await launch();
    await waitFor(() => expect(vault!.settings.autofillEnabled).toBe(false));
  });

  async function forget() {
    await launch();
    await act(async () => {
      await vault!.saveDraft({ ...createEmptyDraft('login'), label: 'site', secret: 'hunter22' });
    });
    await setPassword();
    expect([...mockItems.keys()].some((key) => key.includes('.secret.'))).toBe(true);
    act(() => vault!.lockNow());
  }

  it('erases only after five wrong tries and the phone’s own prompt', async () => {
    await forget();
    const erase = () => act(async () => vault!.eraseVault());
    for (let i = 0; i < 4; i += 1) await submit('wrong');
    expect(vault!.vaultGate.eraseOffered).toBe(false);
    localAuth.authenticateAsync.mockClear();
    expect(await erase()).toBe(false);
    expect(localAuth.authenticateAsync).not.toHaveBeenCalled();

    await submit('wrong');
    expect(vault!.vaultGate.eraseOffered).toBe(true);
    localAuth.authenticateAsync.mockResolvedValueOnce({ success: false, error: 'user_cancel' } as never);
    expect(await erase()).toBe(false);
    expect(mockItems.has('local-secret-vault.gate')).toBe(true);

    expect(await erase()).toBe(true);
    expect([...mockItems.keys()]).toEqual([]);
    expect(mockReload).toHaveBeenCalledTimes(1);
    expect(vault!.sessionLocked).toBe(true);
  });

  it('stays locked behind the password when erasing stops halfway', async () => {
    await forget();
    for (let i = 0; i < 5; i += 1) await submit('wrong');
    mockFail.erase = 'local-secret-vault.index';
    expect(await act(async () => vault!.eraseVault())).toBe(false);
    expect(mockItems.has('local-secret-vault.gate')).toBe(true);
    expect(mockReload).not.toHaveBeenCalled();
    expect(vault!.statusMessage?.tone).toBe('error');

    mockFail.erase = '';
    await launch();
    expect(vault!.vaultGate.eraseOffered).toBe(true);
    expect(await act(async () => vault!.eraseVault())).toBe(true);
    expect([...mockItems.keys()]).toEqual([]);
  });

  it('never offers it on Android, where clearing the app’s data does the same', async () => {
    const { Platform } = jest.requireActual('react-native');
    const os = Platform.OS;
    Platform.OS = 'android';
    try {
      await forget();
      for (let i = 0; i < 6; i += 1) {
        await submit('wrong');
        clock += 60_000;
      }
      expect(vault!.vaultGate.eraseOffered).toBe(false);
      expect(await act(async () => vault!.eraseVault())).toBe(false);
    } finally {
      Platform.OS = os;
    }
  });
});

describe('the stored record', () => {
  it('accepts the same password typed with composed or decomposed accents', async () => {
    const record = await createGateRecord('café au lait', null);
    expect(await verifyGatePassword(record, 'cafe\u0301 au lait')).toBe(true);
    expect(await verifyGatePassword(record, 'cafe au lait')).toBe(false);
  });

  it('rejects anything malformed', async () => {
    const record = await createGateRecord('hunter22', null);
    expect(parseGateRecord(JSON.stringify(record))).toEqual(record);
    for (const bad of ['', 'null', '[]', '{}', JSON.stringify({ ...record, v: 2 }), JSON.stringify({ ...record, hash: 'x' }), JSON.stringify({ ...record, iterations: 0 }), JSON.stringify({ ...record, bio: 1 })]) {
      expect(parseGateRecord(bad)).toBeNull();
    }
  });
});
