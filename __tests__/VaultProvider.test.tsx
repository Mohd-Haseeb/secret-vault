import { act, configure, render, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import * as LocalAuthentication from 'expo-local-authentication';
import React from 'react';
import { AccessibilityInfo, AppState, AppStateStatus } from 'react-native';
import { SecretDraft, SecretSummary, VaultSettings } from '../src/types';
import { useVault, VaultProvider } from '../src/vault/VaultProvider';

// Suites run in parallel; the default second is too short on a busy machine.
configure({ asyncUtilTimeout: 5000 });

const mockLoadVaultSettings = jest.fn();
const mockSaveVaultSettings = jest.fn();
const mockDeleteSecretEntry = jest.fn();
const mockLoadProtectedSecretValue = jest.fn();
const mockLoadSecretSummaries = jest.fn();
const mockSaveSecretEntry = jest.fn();
const mockUpdateSecretMetadata = jest.fn();
const mockPatchSecretMetadata = jest.fn();
const mockCopySensitiveText = jest.fn();
const mockReplaceAutofillCredentials = jest.fn();
const mockUpsertAutofillCredential = jest.fn();
const mockRemoveAutofillCredential = jest.fn();
const mockClearAutofillCredentials = jest.fn();
const mockIsAutofillSupported = jest.fn();
const mockIsAutofillServiceSelected = jest.fn();
const mockOpenAutofillSettings = jest.fn();
const mockOpenAutofillServicePicker = jest.fn();
const mockDisableAutofillService = jest.fn();
const mockGetBrowserAutofillModes = jest.fn();
const mockOpenBrowserAutofillSettings = jest.fn();
const mockGetPendingSaves = jest.fn();
const mockPendingState: { listed: { id: string; password?: string }[] } = { listed: [] };
const mockDiscardPendingSave = jest.fn();
const mockConsumeUsageEvents = jest.fn();
const mockSetAutofillOptions = jest.fn();
const mockLoadSecretFields = jest.fn();
const mockLoadTotpUri = jest.fn();
const mockLoadPasswordHistory = jest.fn();

jest.mock('../modules/vault-autofill', () => ({
  copySensitiveText: (...a: unknown[]) => mockCopySensitiveText(...a),
  replaceAutofillCredentials: (...a: unknown[]) =>
    mockReplaceAutofillCredentials(...a),
  upsertAutofillCredential: (...a: unknown[]) =>
    mockUpsertAutofillCredential(...a),
  removeAutofillCredential: (...a: unknown[]) =>
    mockRemoveAutofillCredential(...a),
  clearAutofillCredentials: (...a: unknown[]) =>
    mockClearAutofillCredentials(...a),
  isAutofillSupported: (...a: unknown[]) => mockIsAutofillSupported(...a),
  isAutofillServiceSelected: (...a: unknown[]) =>
    mockIsAutofillServiceSelected(...a),
  openAutofillSettings: (...a: unknown[]) => mockOpenAutofillSettings(...a),
  openAutofillServicePicker: (...a: unknown[]) => mockOpenAutofillServicePicker(...a),
  disableAutofillService: (...a: unknown[]) => mockDisableAutofillService(...a),
  getBrowserAutofillModes: (...a: unknown[]) => mockGetBrowserAutofillModes(...a),
  openBrowserAutofillSettings: (...a: unknown[]) => mockOpenBrowserAutofillSettings(...a),
  getPendingSaves: (...a: unknown[]) => mockGetPendingSaves(...a),
  listPendingSaves: async (...a: unknown[]) => {
    mockPendingState.listed = ((await mockGetPendingSaves(...a)) ?? []) as { id: string; password?: string }[];
    return mockPendingState.listed;
  },
  getPendingSavePassword: async (id: string) =>
    mockPendingState.listed.find((p) => p.id === id)?.password ?? null,
  discardPendingSave: (...a: unknown[]) => mockDiscardPendingSave(...a),
  consumeAutofillUsageEvents: (...a: unknown[]) => mockConsumeUsageEvents(...a),
  setAutofillOptions: (...a: unknown[]) => mockSetAutofillOptions(...a),
  getUnsyncedPasskeys: async () => [],
  markPasskeysSynced: async () => true,
  upsertNativePasskeys: async () => undefined,
  removeNativePasskey: async () => undefined,
  deriveKeyPbkdf2Native: async () => null,
}));

jest.mock('../src/storage/settingsStorage', () => ({
  defaultVaultSettings: {
    lockTimeout: 'immediate',
    clipboardTimeout: '45s',
    requireAuthOnReveal: true,
    blockScreenshots: true,
    autofillEnabled: false,
    autofillCopyTotp: true,
    autofillOfferSave: true,
  },
  loadVaultSettings: (...args: unknown[]) => mockLoadVaultSettings(...args),
  saveVaultSettings: (...args: unknown[]) => mockSaveVaultSettings(...args),
}));

jest.mock('../src/storage/vaultStorage', () => ({
  deleteSecretEntry: (...args: unknown[]) => mockDeleteSecretEntry(...args),
  loadProtectedSecretValue: (...args: unknown[]) =>
    mockLoadProtectedSecretValue(...args),
  loadSecretSummaries: (...args: unknown[]) => mockLoadSecretSummaries(...args),
  loadSecretFields: (...args: unknown[]) => mockLoadSecretFields(...args),
  loadTotpUri: (...args: unknown[]) => mockLoadTotpUri(...args),
  loadPasswordHistory: (...args: unknown[]) => mockLoadPasswordHistory(...args),
  saveSecretEntry: (...args: unknown[]) => mockSaveSecretEntry(...args),
  updateSecretMetadata: (...args: unknown[]) =>
    mockUpdateSecretMetadata(...args),
  patchSecretMetadata: (...args: unknown[]) => mockPatchSecretMetadata(...args),
  // The provider reads the index strictly; derive it from the summaries mock.
  loadVaultIndex: async () => ({ entries: await mockLoadSecretSummaries(), skipped: 0 }),
  saveSecretEntries: async (entries: unknown[]) => {
    for (const entry of entries) await mockSaveSecretEntry(entry);
  },
  purgeExpiredTrash: async () => [],
  scanOrphanedSecrets: async () => 0,
  recoverOrphanedSecrets: async () => [],
}));

jest.mock('expo-clipboard', () => ({
  getStringAsync: jest.fn(),
  setString: jest.fn(),
  setStringAsync: jest.fn(),
}));

jest.mock('expo-local-authentication', () => ({
  SecurityLevel: {
    NONE: 0,
    SECRET: 1,
  },
  authenticateAsync: jest.fn(),
  getEnrolledLevelAsync: jest.fn(),
  hasHardwareAsync: jest.fn(),
}));

type VaultSnapshot = ReturnType<typeof useVault>;

const mockedClipboard = Clipboard as jest.Mocked<typeof Clipboard>;
const mockedLocalAuth = LocalAuthentication as jest.Mocked<
  typeof LocalAuthentication
>;

function createSummary(
  overrides: Partial<SecretSummary> = {},
): SecretSummary {
  return {
    id: 'secret-1',
    label: 'Email',
    tags: [],
    pinned: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function createDraft(overrides: Partial<SecretDraft> = {}): SecretDraft {
  return {
    label: 'Email',
    secret: 'super-secret',
    notes: '',
    tags: '',
    collection: '',
    username: '',
    websites: '',
    kind: 'secret',
    fields: [],
    secretFields: [],
    totp: '',
    ...overrides,
  };
}

describe('VaultProvider', () => {
  let latestVault: VaultSnapshot | null = null;
  let appStateListener: ((state: AppStateStatus) => void) | null = null;

  function Harness() {
    latestVault = useVault();
    return null;
  }

  async function renderProvider({
    entries = [],
    settings,
    withAuth = false,
  }: {
    entries?: SecretSummary[];
    settings?: Partial<VaultSettings>;
    withAuth?: boolean;
  } = {}) {
    latestVault = null;
    mockLoadSecretSummaries.mockResolvedValue(entries);
    mockLoadVaultSettings.mockResolvedValue({
      lockTimeout: 'immediate',
      clipboardTimeout: '45s',
      requireAuthOnReveal: true,
      blockScreenshots: true,
      autofillEnabled: false,
      autofillCopyTotp: true,
      autofillOfferSave: true,
      ...settings,
    });
    mockedLocalAuth.hasHardwareAsync.mockResolvedValue(withAuth);
    mockedLocalAuth.getEnrolledLevelAsync.mockResolvedValue(
      withAuth
        ? LocalAuthentication.SecurityLevel.SECRET
        : LocalAuthentication.SecurityLevel.NONE,
    );
    if (!mockedLocalAuth.authenticateAsync.getMockImplementation()) {
      mockedLocalAuth.authenticateAsync.mockResolvedValue({
        success: true,
      } as Awaited<ReturnType<typeof LocalAuthentication.authenticateAsync>>);
    }

    render(
      <VaultProvider>
        <Harness />
      </VaultProvider>,
    );

    await waitFor(() => {
      expect(latestVault).not.toBeNull();
      expect(latestVault?.isLoading).toBe(false);
    });
  }

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useRealTimers();
    mockCopySensitiveText.mockResolvedValue(false);
    mockGetPendingSaves.mockResolvedValue([]);
    mockDiscardPendingSave.mockResolvedValue(undefined);
    mockConsumeUsageEvents.mockResolvedValue([]);
    mockSetAutofillOptions.mockResolvedValue(undefined);
    mockLoadSecretFields.mockResolvedValue([]);
    mockLoadTotpUri.mockResolvedValue(null);
    mockLoadPasswordHistory.mockResolvedValue([]);
    mockIsAutofillSupported.mockReturnValue(false);
    mockIsAutofillServiceSelected.mockResolvedValue(false);
    mockOpenAutofillSettings.mockResolvedValue(true);
    mockOpenAutofillServicePicker.mockResolvedValue(true);
    mockDisableAutofillService.mockResolvedValue(true);
    mockGetBrowserAutofillModes.mockResolvedValue([
      { packageName: 'com.android.chrome', name: 'Chrome', mode: 'off' },
    ]);
    mockOpenBrowserAutofillSettings.mockResolvedValue(true);
    mockReplaceAutofillCredentials.mockResolvedValue(undefined);
    mockUpsertAutofillCredential.mockResolvedValue(undefined);
    mockRemoveAutofillCredential.mockResolvedValue(undefined);
    mockClearAutofillCredentials.mockResolvedValue(undefined);
    mockSaveVaultSettings.mockResolvedValue(undefined);
    mockSaveSecretEntry.mockResolvedValue(undefined);
    mockDeleteSecretEntry.mockResolvedValue(undefined);
    mockUpdateSecretMetadata.mockResolvedValue(undefined);
    mockPatchSecretMetadata.mockResolvedValue(undefined);
    (
      require('expo-screen-capture') as {
        preventScreenCaptureAsync: jest.Mock;
        allowScreenCaptureAsync: jest.Mock;
      }
    ).preventScreenCaptureAsync.mockResolvedValue(undefined);
    const cover = require('expo-screen-capture') as {
      enableAppSwitcherProtectionAsync: jest.Mock;
      disableAppSwitcherProtectionAsync: jest.Mock;
    };
    cover.enableAppSwitcherProtectionAsync.mockResolvedValue(undefined);
    cover.disableAppSwitcherProtectionAsync.mockResolvedValue(undefined);
    (
      require('expo-screen-capture') as { allowScreenCaptureAsync: jest.Mock }
    ).allowScreenCaptureAsync.mockResolvedValue(undefined);
    jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((_, listener) => {
        appStateListener = listener;
        return { remove: jest.fn() };
      });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('rejects duplicate labels case-insensitively when saving', async () => {
    await renderProvider({
      entries: [createSummary({ id: 'gmail-1', label: 'Gmail' })],
    });

    let didSave = false;
    await act(async () => {
      didSave = await latestVault!.saveDraft(
        createDraft({ label: '  gmail  ', secret: 'another-secret' }),
      );
    });

    expect(didSave).toBe(false);
    expect(mockSaveSecretEntry).not.toHaveBeenCalled();
    expect(latestVault?.statusMessage).toEqual({
      tone: 'error',
      text: 'An entry with this name already exists.',
    });
  });

  it('allows editing an existing secret without treating its own label as a duplicate', async () => {
    await renderProvider({
      entries: [createSummary({ id: 'gmail-1', label: 'Gmail', pinned: true })],
    });

    let didSave = false;
    await act(async () => {
      didSave = await latestVault!.saveDraft(
        createDraft({
          id: 'gmail-1',
          createdAt: '2026-01-01T00:00:00.000Z',
          label: ' gmail ',
          secret: 'updated-secret',
        }),
      );
    });

    expect(didSave).toBe(true);
    expect(mockSaveSecretEntry).toHaveBeenCalledTimes(1);
  });

  it('persists settings updates with the merged settings object', async () => {
    await renderProvider({
      settings: { clipboardTimeout: '45s', blockScreenshots: true },
    });

    await act(async () => {
      await latestVault!.updateSettings({ clipboardTimeout: '90s' });
    });

    expect(mockSaveVaultSettings).toHaveBeenCalledWith({
      lockTimeout: 'immediate',
      clipboardTimeout: '90s',
      requireAuthOnReveal: true,
      blockScreenshots: true,
      autofillEnabled: false,
      autofillCopyTotp: true,
      autofillOfferSave: true,
    });
    expect(latestVault?.settings.clipboardTimeout).toBe('90s');
  });

  it('keeps no undo buffer when the vault locks while a delete is finishing', async () => {
    mockLoadProtectedSecretValue.mockResolvedValue('top-secret');
    await renderProvider({
      entries: [createSummary({ id: 'secret-1', label: 'Email' })],
      settings: { requireAuthOnReveal: false },
    });
    let finishCheck: (value: boolean) => void = () => undefined;
    jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockImplementation(
      () => new Promise<boolean>((resolve) => (finishCheck = resolve)),
    );

    let deleting: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      deleting = latestVault!.deleteSecret('secret-1');
      await new Promise((resolve) => setTimeout(resolve, 0));
      latestVault!.lockNow();
      finishCheck(false);
      await deleting;
    });

    expect(latestVault?.sessionLocked).toBe(true);
    expect(latestVault?.hasPendingUndo).toBe(false);
  });

  it('deletes a secret and restores it through undo', async () => {
    mockLoadProtectedSecretValue.mockResolvedValue('top-secret');

    await renderProvider({
      entries: [createSummary({ id: 'secret-1', label: 'Email' })],
      settings: { requireAuthOnReveal: false },
    });

    let didDelete = false;
    await act(async () => {
      didDelete = await latestVault!.deleteSecret('secret-1');
    });

    expect(didDelete).toBe(true);
    expect(mockDeleteSecretEntry).not.toHaveBeenCalled();
    expect(mockPatchSecretMetadata).toHaveBeenCalledWith([
      {
        id: 'secret-1',
        patch: { deletedAt: expect.any(String), pinned: false },
      },
    ]);
    expect(latestVault?.entries).toEqual([]);
    expect(latestVault?.trashedEntries).toHaveLength(1);
    expect(latestVault?.trashedEntries[0].id).toBe('secret-1');
    expect(latestVault?.hasPendingUndo).toBe(true);

    await act(async () => {
      await latestVault!.undoDelete();
    });

    expect(mockPatchSecretMetadata).toHaveBeenLastCalledWith([
      {
        id: 'secret-1',
        patch: { deletedAt: undefined },
      },
    ]);
    expect(latestVault?.entries).toHaveLength(1);
    expect(latestVault?.trashedEntries).toEqual([]);
    expect(latestVault?.hasPendingUndo).toBe(false);
  });

  it('copies a secret and clears the clipboard after the configured timeout', async () => {
    jest.useFakeTimers();
    mockLoadProtectedSecretValue.mockResolvedValue('copied-secret');
    mockedClipboard.setStringAsync.mockResolvedValue(true);
    mockedClipboard.getStringAsync.mockResolvedValue('copied-secret');

    await renderProvider({
      entries: [createSummary({ id: 'secret-1' })],
      settings: {
        requireAuthOnReveal: false,
        clipboardTimeout: '15s',
      },
    });

    let didCopy = false;
    await act(async () => {
      didCopy = await latestVault!.copySecret('secret-1');
    });

    expect(didCopy).toBe(true);
    expect(mockedClipboard.setStringAsync).toHaveBeenCalledWith('copied-secret');

    await act(async () => {
      jest.advanceTimersByTime(15_000);
    });

    await waitFor(() => {
      expect(mockedClipboard.setStringAsync).toHaveBeenCalledWith('');
    });
  });

  it('locks after the timeout based on timestamps, not JS timers', async () => {
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    await renderProvider({ settings: { lockTimeout: '15s' } });

    act(() => appStateListener?.('background'));
    expect(latestVault?.sessionLocked).toBe(false);

    now.mockReturnValue(1_014_999);
    act(() => appStateListener?.('active'));
    expect(latestVault?.sessionLocked).toBe(false);

    now.mockReturnValue(2_000_000);
    act(() => appStateListener?.('inactive'));
    act(() => appStateListener?.('background'));
    now.mockReturnValue(2_015_000);
    act(() => appStateListener?.('active'));
    expect(latestVault?.sessionLocked).toBe(true);
    expect(latestVault?.lockVersion).toBe(1);
  });

  it('locks immediately when leaving with the immediate timeout', async () => {
    await renderProvider();
    act(() => appStateListener?.('inactive'));
    act(() => appStateListener?.('background'));
    expect(latestVault?.sessionLocked).toBe(true);
  });

  it('stays unlocked behind Control Center or a permission alert (iOS inactive)', async () => {
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    await renderProvider();
    act(() => appStateListener?.('inactive'));
    expect(latestVault?.sessionLocked).toBe(false);
    now.mockReturnValue(1_060_000);
    act(() => appStateListener?.('active'));
    expect(latestVault?.sessionLocked).toBe(false);
    expect(latestVault?.lockVersion).toBe(0);
  });

  it('covers the app in the iOS app switcher', async () => {
    const { enableAppSwitcherProtectionAsync } =
      require('expo-screen-capture') as { enableAppSwitcherProtectionAsync: jest.Mock };
    enableAppSwitcherProtectionAsync.mockClear();
    await renderProvider({ settings: { blockScreenshots: false } });
    expect(enableAppSwitcherProtectionAsync).toHaveBeenCalledWith(1);
  });

  it('does not lock because of the auth prompt moving AppState', async () => {
    await renderProvider({ entries: [createSummary()], withAuth: true });
    mockLoadProtectedSecretValue.mockResolvedValue('value');
    mockedLocalAuth.authenticateAsync.mockImplementation(async () => {
      appStateListener?.('inactive');
      appStateListener?.('background');
      appStateListener?.('active');
      return { success: true } as never;
    });
    // Cold start auto-prompt already unlocked; make sure we are unlocked.
    await waitFor(() => expect(latestVault?.sessionLocked).toBe(false));

    let value: string | null = null;
    await act(async () => {
      value = await latestVault!.revealSecret('secret-1');
    });
    expect(value).toBe('value');
    expect(latestVault?.sessionLocked).toBe(false);
    expect(latestVault?.lockVersion).toBe(0);
  });

  it('locks when the user leaves the app during an auth prompt', async () => {
    await renderProvider({ entries: [createSummary()], withAuth: true });
    await waitFor(() => expect(latestVault?.sessionLocked).toBe(false));
    mockLoadProtectedSecretValue.mockResolvedValue('value');
    const original = Object.getOwnPropertyDescriptor(AppState, 'currentState');
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true });
    mockedLocalAuth.authenticateAsync.mockImplementation(async () => {
      // Home pressed while the prompt is up: the OS cancels the prompt.
      appStateListener?.('background');
      return { success: false, error: 'system_cancel' } as never;
    });

    await act(async () => {
      await latestVault!.revealSecret('secret-1');
    });
    if (original) Object.defineProperty(AppState, 'currentState', original);
    expect(latestVault?.sessionLocked).toBe(true);
  });

  it('does not lock when the user cancels the prompt themselves', async () => {
    await renderProvider({ entries: [createSummary()], withAuth: true });
    await waitFor(() => expect(latestVault?.sessionLocked).toBe(false));
    mockedLocalAuth.authenticateAsync.mockImplementation(async () => {
      appStateListener?.('background');
      return { success: false, error: 'user_cancel' } as never;
    });
    await act(async () => {
      await latestVault!.revealSecret('secret-1');
    });
    await act(async () => {
      appStateListener?.('active');
    });
    expect(latestVault?.sessionLocked).toBe(false);
  });

  it('starts locked on cold start when device auth is available and prompts once', async () => {
    mockedLocalAuth.authenticateAsync.mockResolvedValue({
      success: false,
      error: 'user_cancel',
    } as never);
    await renderProvider({ withAuth: true });

    await waitFor(() =>
      expect(mockedLocalAuth.authenticateAsync).toHaveBeenCalledTimes(1),
    );
    expect(latestVault?.sessionLocked).toBe(true);

    // Cancel does not re-prompt automatically; Unlock retries.
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockedLocalAuth.authenticateAsync).toHaveBeenCalledTimes(1);

    mockedLocalAuth.authenticateAsync.mockResolvedValue({
      success: true,
    } as never);
    await act(async () => {
      await latestVault!.unlockVault();
    });
    expect(latestVault?.sessionLocked).toBe(false);
  });

  it('shows 2FA codes right after an unlock without a second prompt, and asks later', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const now = new Date('2026-12-04T10:00:00Z').getTime();
    jest.setSystemTime(now);
    mockLoadTotpUri.mockResolvedValue('otpauth://totp/GitHub:me?secret=JBSWY3DPEHPK3PXP&issuer=GitHub');
    await renderProvider({
      withAuth: true,
      entries: [createSummary({ id: 'login', label: 'GitHub', kind: 'login', hasTotp: true })],
    });
    await waitFor(() => expect(latestVault?.sessionLocked).toBe(false));
    expect(mockedLocalAuth.authenticateAsync).toHaveBeenCalledTimes(1);

    let codes: Record<string, unknown> | null = null;
    await act(async () => {
      codes = await latestVault!.revealAllTotp();
    });
    expect(Object.keys(codes ?? {})).toEqual(['login']);
    // The unlock a moment ago counts: no second prompt.
    expect(mockedLocalAuth.authenticateAsync).toHaveBeenCalledTimes(1);

    jest.setSystemTime(now + 60_000);
    mockedLocalAuth.authenticateAsync.mockResolvedValue({ success: false, error: 'user_cancel' } as never);
    await act(async () => {
      codes = await latestVault!.revealAllTotp();
    });
    expect(codes).toBeNull();
    expect(mockedLocalAuth.authenticateAsync).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });

  it('auto-prompts again after a new lock event on foreground return', async () => {
    await renderProvider({ withAuth: true });
    await waitFor(() => expect(latestVault?.sessionLocked).toBe(false));
    mockedLocalAuth.authenticateAsync.mockClear();

    act(() => appStateListener?.('background'));
    expect(latestVault?.sessionLocked).toBe(true);
    await act(async () => {
      appStateListener?.('active');
    });
    await waitFor(() => expect(latestVault?.sessionLocked).toBe(false));
    expect(mockedLocalAuth.authenticateAsync).toHaveBeenCalledTimes(1);
  });

  it('is unlocked on cold start without device auth', async () => {
    await renderProvider();
    expect(latestVault?.sessionLocked).toBe(false);
  });

  it('pins without authentication and keeps updatedAt', async () => {
    await renderProvider({
      entries: [createSummary()],
      settings: { requireAuthOnReveal: true },
    });

    let ok = false;
    await act(async () => {
      ok = await latestVault!.togglePinned(latestVault!.entries[0]);
    });

    expect(ok).toBe(true);
    expect(mockedLocalAuth.authenticateAsync).not.toHaveBeenCalled();
    expect(mockLoadProtectedSecretValue).not.toHaveBeenCalled();
    expect(mockSaveSecretEntry).not.toHaveBeenCalled();
    // A metadata patch: only `pinned`, merged under the index lock.
    expect(mockPatchSecretMetadata).toHaveBeenCalledWith([
      { id: 'secret-1', patch: { pinned: true } },
    ]);
    expect(latestVault?.entries[0].pinned).toBe(true);
    expect(latestVault?.entries[0].updatedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('locks after a long trip to settings opened by the app', async () => {
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    await renderProvider();
    await act(async () => {
      await latestVault!.openBrowserAutofillSettings('com.android.chrome');
    });
    act(() => appStateListener?.('background'));
    expect(latestVault?.sessionLocked).toBe(false);
    now.mockReturnValue(1_000_000 + 3 * 60 * 1000);
    act(() => appStateListener?.('active'));
    expect(latestVault?.sessionLocked).toBe(true);
  });

  it('does not lock when returning from autofill settings', async () => {
    await renderProvider();
    await act(async () => {
      await latestVault!.openAutofillSettings();
    });
    act(() => appStateListener?.('background'));
    act(() => appStateListener?.('active'));
    expect(latestVault?.sessionLocked).toBe(false);

    act(() => appStateListener?.('background'));
    expect(latestVault?.sessionLocked).toBe(true);
  });

  it('keeps action functions stable across data changes', async () => {
    await renderProvider({ entries: [createSummary()] });
    const before = latestVault!;
    await act(async () => {
      await latestVault!.updateSettings({ clipboardTimeout: '15s' });
    });
    expect(latestVault!.saveDraft).toBe(before.saveDraft);
    expect(latestVault!.copySecret).toBe(before.copySecret);
    expect(latestVault!.togglePinned).toBe(before.togglePinned);
    expect(latestVault!.unlockVault).toBe(before.unlockVault);
  });

  it('merges two quick settings updates without losing the first', async () => {
    await renderProvider();
    await act(async () => {
      await Promise.all([
        latestVault!.updateSettings({ clipboardTimeout: '90s' }),
        latestVault!.updateSettings({ lockTimeout: '30s' }),
      ]);
    });
    expect(latestVault?.settings).toMatchObject({
      clipboardTimeout: '90s',
      lockTimeout: '30s',
    });
    expect(mockSaveVaultSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({ clipboardTimeout: '90s', lockTimeout: '30s' }),
    );
  });

  it('copies the password natively when available and skips JS clipboard', async () => {
    mockLoadProtectedSecretValue.mockResolvedValue('pw');
    mockCopySensitiveText.mockResolvedValue(true);
    await renderProvider({
      entries: [createSummary()],
      settings: { requireAuthOnReveal: false, clipboardTimeout: '15s' },
    });

    let ok = false;
    await act(async () => {
      ok = await latestVault!.copySecret('secret-1');
    });
    expect(ok).toBe(true);
    expect(mockCopySensitiveText).toHaveBeenCalledWith('pw', 15_000);
    expect(mockedClipboard.setStringAsync).not.toHaveBeenCalled();
    expect(latestVault?.statusMessage?.text).toMatch(/^Password copied/);
  });

  it('copies the username without auth', async () => {
    mockCopySensitiveText.mockResolvedValue(true);
    await renderProvider({
      entries: [createSummary({ username: 'me@x.com' })],
    });
    let ok = false;
    await act(async () => {
      ok = await latestVault!.copyUsername('secret-1');
    });
    expect(ok).toBe(true);
    expect(mockCopySensitiveText).toHaveBeenCalledWith('me@x.com', 45_000);
    expect(mockedLocalAuth.authenticateAsync).not.toHaveBeenCalled();
    expect(latestVault?.statusMessage?.text).toMatch(/^Username copied/);
  });

  it('copies a non-secret template field without auth', async () => {
    mockCopySensitiveText.mockResolvedValue(true);
    await renderProvider({
      entries: [
        createSummary({
          kind: 'card',
          fields: [{ key: 'holder', label: 'Name on card', value: 'A Person' }],
        }),
      ],
    });
    let ok = false;
    await act(async () => {
      ok = await latestVault!.copyField('secret-1', 'holder');
    });
    expect(ok).toBe(true);
    expect(mockCopySensitiveText).toHaveBeenCalledWith('A Person', 45_000);
    expect(mockedLocalAuth.authenticateAsync).not.toHaveBeenCalled();
    expect(latestVault?.statusMessage?.text).toMatch(/^Name on card copied/);

    await act(async () => {
      ok = await latestVault!.copyField('secret-1', 'missing');
    });
    expect(ok).toBe(false);
  });

  it('clears the owned clipboard value on return to active after the deadline', async () => {
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(5_000_000);
    mockLoadProtectedSecretValue.mockResolvedValue('pw');
    mockedClipboard.setStringAsync.mockResolvedValue(true);
    mockedClipboard.getStringAsync.mockResolvedValue('pw');
    await renderProvider({
      entries: [createSummary()],
      settings: {
        requireAuthOnReveal: false,
        clipboardTimeout: '15s',
        lockTimeout: '60s',
      },
    });
    await act(async () => {
      await latestVault!.copySecret('secret-1');
    });
    mockedClipboard.setStringAsync.mockClear();

    now.mockReturnValue(5_020_000);
    await act(async () => {
      appStateListener?.('active');
    });
    await waitFor(() =>
      expect(mockedClipboard.setStringAsync).toHaveBeenCalledWith(''),
    );
  });

  describe('autofill', () => {
    const loginEntries = [
      createSummary({ id: 'login', label: 'GitHub', username: 'me', websites: ['github.com'] }),
      createSummary({ id: 'plain', label: 'Note' }),
    ];

    it('refuses to enable without runtime support', async () => {
      await renderProvider({ entries: loginEntries, withAuth: true });
      await waitFor(() => expect(latestVault?.sessionLocked).toBe(false));
      let result = true;
      await act(async () => {
        result = await latestVault!.setAutofillEnabled(true);
      });
      expect(result).toBe(false);
      expect(latestVault?.statusMessage?.tone).toBe('error');
      expect(mockReplaceAutofillCredentials).not.toHaveBeenCalled();
    });

    it('authenticates even when requireAuthOnReveal is off and syncs login entries only', async () => {
      mockIsAutofillSupported.mockReturnValue(true);
      mockLoadProtectedSecretValue.mockResolvedValue('pw');
      await renderProvider({
        entries: loginEntries,
        withAuth: true,
        settings: { requireAuthOnReveal: false },
      });
      await waitFor(() => expect(latestVault?.sessionLocked).toBe(false));
      mockedLocalAuth.authenticateAsync.mockClear();

      let result = false;
      await act(async () => {
        result = await latestVault!.setAutofillEnabled(true);
      });

      expect(result).toBe(true);
      expect(mockedLocalAuth.authenticateAsync).toHaveBeenCalledTimes(1);
      expect(mockReplaceAutofillCredentials).toHaveBeenCalledWith([
        { id: 'login', label: 'GitHub', username: 'me', password: 'pw', websites: ['github.com'] },
      ]);
      expect(mockSaveVaultSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ autofillEnabled: true }),
      );
      expect(latestVault?.settings.autofillEnabled).toBe(true);
      expect(latestVault?.statusMessage?.tone).toBe('info');
    });

    it('does not enable when authentication is cancelled', async () => {
      mockIsAutofillSupported.mockReturnValue(true);
      await renderProvider({ entries: loginEntries, withAuth: true });
      await waitFor(() => expect(latestVault?.sessionLocked).toBe(false));
      mockedLocalAuth.authenticateAsync.mockResolvedValue({
        success: false,
        error: 'user_cancel',
      } as never);
      let result = true;
      await act(async () => {
        result = await latestVault!.setAutofillEnabled(true);
      });
      expect(result).toBe(false);
      expect(mockReplaceAutofillCredentials).not.toHaveBeenCalled();
    });

    it('clears the store when disabled', async () => {
      await renderProvider({ settings: { autofillEnabled: true } });
      await act(async () => {
        await latestVault!.setAutofillEnabled(false);
      });
      expect(mockClearAutofillCredentials).toHaveBeenCalled();
      expect(latestVault?.settings.autofillEnabled).toBe(false);
    });

    it('syncs saves, deletes and undo when enabled, tolerating failures', async () => {
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      mockLoadProtectedSecretValue.mockResolvedValue('pw');
      await renderProvider({
        entries: loginEntries,
        settings: { autofillEnabled: true, requireAuthOnReveal: false },
      });

      await act(async () => {
        await latestVault!.saveDraft(
          createDraft({
            id: 'login',
            kind: 'login',
            label: 'GitHub',
            username: 'me',
            websites: 'https://github.com',
            secret: 'new',
          }),
        );
      });
      expect(mockUpsertAutofillCredential).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'login', password: 'new', websites: ['github.com'] }),
      );

      await act(async () => {
        await latestVault!.saveDraft(
          createDraft({ id: 'login', label: 'GitHub', secret: 'new' }),
        );
      });
      expect(mockRemoveAutofillCredential).toHaveBeenCalledWith('login');

      mockRemoveAutofillCredential.mockRejectedValueOnce(new Error('native'));
      let deleted = false;
      await act(async () => {
        deleted = await latestVault!.deleteSecret('plain');
      });
      expect(deleted).toBe(true);
      expect(mockRemoveAutofillCredential).toHaveBeenCalledWith('plain');

      mockUpsertAutofillCredential.mockClear();
      await act(async () => {
        await latestVault!.undoDelete();
      });
      // 'plain' is not a login entry -> no upsert.
      expect(mockUpsertAutofillCredential).not.toHaveBeenCalled();
    });

    it('does not touch the autofill store when disabled', async () => {
      await renderProvider();
      await act(async () => {
        await latestVault!.saveDraft(
          createDraft({ label: 'X', username: 'me' }),
        );
      });
      expect(mockUpsertAutofillCredential).not.toHaveBeenCalled();
      expect(mockRemoveAutofillCredential).not.toHaveBeenCalled();
    });

    it('exposes autofill status and refreshes it', async () => {
      mockIsAutofillSupported.mockReturnValue(true);
      mockIsAutofillServiceSelected.mockResolvedValue(false);
      await renderProvider();
      await waitFor(() =>
        expect(latestVault?.autofill).toEqual({
          supported: true,
          serviceSelected: false,
          browsers: [{ packageName: 'com.android.chrome', name: 'Chrome', mode: 'off' }],
        }),
      );
      mockIsAutofillServiceSelected.mockResolvedValue(true);
      await act(async () => {
        appStateListener?.('active');
      });
      await waitFor(() => expect(latestVault?.autofill.serviceSelected).toBe(true));
    });

    it('reports Chrome third-party mode only when autofill is supported', async () => {
      mockIsAutofillSupported.mockReturnValue(false);
      await renderProvider();
      await waitFor(() => expect(latestVault?.isLoading).toBe(false));
      expect(latestVault?.autofill.browsers).toEqual([]);
      expect(mockGetBrowserAutofillModes).not.toHaveBeenCalled();
    });

    it('opens the service picker and the Chrome setting', async () => {
      await renderProvider();
      await act(async () => {
        await latestVault!.chooseOtherAutofillService();
        await latestVault!.openBrowserAutofillSettings('com.android.chrome');
      });
      expect(mockOpenAutofillServicePicker).toHaveBeenCalledTimes(1);
      expect(mockOpenBrowserAutofillSettings).toHaveBeenCalledWith('com.android.chrome');
      expect(latestVault?.statusMessage).toBeNull();
    });

    it('releases the autofill service and refreshes the status', async () => {
      mockIsAutofillSupported.mockReturnValue(true);
      mockIsAutofillServiceSelected.mockResolvedValue(true);
      await renderProvider();
      await waitFor(() => expect(latestVault?.autofill.serviceSelected).toBe(true));
      mockIsAutofillServiceSelected.mockResolvedValue(false);
      let released = false;
      await act(async () => {
        released = await latestVault!.releaseAutofillService();
      });
      expect(released).toBe(true);
      expect(mockDisableAutofillService).toHaveBeenCalledTimes(1);
      expect(latestVault?.autofill.serviceSelected).toBe(false);
      expect(latestVault?.statusMessage?.text).toMatch(/no longer your autofill service/);
    });

    it('explains where to go when the Chrome setting cannot be opened', async () => {
      mockOpenBrowserAutofillSettings.mockResolvedValue(false);
      await renderProvider();
      await act(async () => {
        await latestVault!.openBrowserAutofillSettings('com.android.chrome');
      });
      expect(latestVault?.statusMessage?.text).toMatch(/Autofill using another service/);
    });
  });
});
