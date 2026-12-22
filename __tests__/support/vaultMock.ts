/**
 * Stand-in for src/vault/VaultProvider in screen tests:
 *   jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);
 * Tests set `vaultMock.state` and read `vaultMock.actions.<name>` (jest.fn, resolves undefined unless set).
 */
import { useSyncExternalStore } from 'react';
import type { SecretSummary, VaultSettings } from '../../src/types';

export const baseSettings: VaultSettings = {
  lockTimeout: '30s',
  clipboardTimeout: '45s',
  requireAuthOnReveal: false,
  blockScreenshots: true,
  autofillEnabled: false,
  autofillCopyTotp: true,
  autofillOfferSave: true,
  autoBackupEnabled: false,
  autofillCards: false,
  expiryReminders: false,
};

export function makeState(patch: Record<string, unknown> = {}): Record<string, any> {
  return {
    entries: [],
    trashedEntries: [],
    isLoading: false,
    loadError: null,
    skippedEntryCount: 0,
    sessionLocked: false,
    lockVersion: 0,
    statusMessage: null,
    supportsRuntimeDeviceAuth: false,
    vaultGate: { password: 'off', biometrics: 'off', biometricsAvailable: false, eraseOffered: false },
    passwordRequest: null,
    settings: { ...baseSettings },
    autofill: { supported: false, enabled: false, isSelectedService: false, browsers: [] },
    hasPendingUndo: false,
    undoLabel: null,
    pendingSaves: [],
    autoBackup: { ready: true, enabled: false, configured: false, hasFolder: false, dirty: false },
    ...patch,
  };
}

export function makeEntry(patch: Partial<SecretSummary> & { id: string }): SecretSummary {
  return {
    label: patch.id,
    tags: [],
    pinned: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...patch,
  };
}

const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

const fns: Record<string, jest.Mock> = {};
const actions = new Proxy({} as Record<string, jest.Mock>, {
  get(_target, name: string) {
    if (!fns[name]) fns[name] = jest.fn(async () => undefined);
    return fns[name];
  },
});

export const vaultMock = {
  state: makeState(),
  actions,
  reset(patch: Record<string, unknown> = {}) {
    for (const key of Object.keys(fns)) delete fns[key];
    vaultMock.state = makeState(patch);
  },
  /** Replaces part of the state and re-renders subscribed components (call inside act). */
  set(patch: Record<string, unknown>) {
    vaultMock.state = { ...vaultMock.state, ...patch };
    listeners.forEach((l) => l());
  },
};

export const vaultProviderMock = {
  useVaultState: (selector: (s: any) => unknown) =>
    useSyncExternalStore(subscribe, () => selector(vaultMock.state)),
  useVaultActions: () => actions,
  useVault: () => ({ ...vaultMock.state, ...actions }),
  shallowEqual: (a: unknown, b: unknown) => a === b,
  VaultProvider: ({ children }: { children: unknown }) => children,
};
