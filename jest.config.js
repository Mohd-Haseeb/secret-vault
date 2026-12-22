const preset = require('jest-expo/jest-preset');

// jest-expo's default pattern only transforms RN/Expo packages. @noble/hashes
// v2 is ESM-only, so let it through the transformer as well.
const transformIgnorePatterns = preset.transformIgnorePatterns.map((pattern) =>
  pattern.startsWith('/node_modules/(?!(')
    ? pattern.replace('/node_modules/(?!(', '/node_modules/(?!(@noble|')
    : pattern,
);

module.exports = {
  preset: 'jest-expo',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  testMatch: ['**/__tests__/**/*.test.ts', '**/__tests__/**/*.test.tsx'],
  // The Chrome extension is its own npm project with its own tests (Vitest).
  modulePathIgnorePatterns: ['<rootDir>/extension/'],
  testTimeout: 20000,
  transformIgnorePatterns,
  watchman: false,
};
