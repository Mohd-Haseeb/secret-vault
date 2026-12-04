jest.mock('expo-screen-capture', () => ({
  allowScreenCaptureAsync: jest.fn().mockResolvedValue(undefined),
  preventScreenCaptureAsync: jest.fn().mockResolvedValue(undefined),
}));


// In-memory AsyncStorage for every suite (the real module throws on import without a native binding).
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
