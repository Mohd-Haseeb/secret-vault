jest.mock('expo-screen-capture', () => ({
  allowScreenCaptureAsync: jest.fn().mockResolvedValue(undefined),
  preventScreenCaptureAsync: jest.fn().mockResolvedValue(undefined),
  enableAppSwitcherProtectionAsync: jest.fn().mockResolvedValue(undefined),
  disableAppSwitcherProtectionAsync: jest.fn().mockResolvedValue(undefined),
}));


// In-memory AsyncStorage for every suite (the real module throws on import without a native binding).
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

// In-memory secure storage. The vault stays locked when the vault-password record can't be read,
// so a missing native module would lock every provider test. Suites can still mock their own.
jest.mock('expo-secure-store', () => {
  const items = new Map<string, string>();
  const id = (key: string, options?: { keychainService?: string }) =>
    `${options?.keychainService ?? ''}/${key}`;
  return {
    getItemAsync: jest.fn(async (key: string, options?: { keychainService?: string }) =>
      items.get(id(key, options)) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string, options?: { keychainService?: string }) => {
      items.set(id(key, options), value);
    }),
    deleteItemAsync: jest.fn(async (key: string, options?: { keychainService?: string }) => {
      items.delete(id(key, options));
    }),
    canUseBiometricAuthentication: jest.fn(() => false),
  };
});
