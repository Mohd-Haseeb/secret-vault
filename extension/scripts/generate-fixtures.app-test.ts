/**
 * Writes test/fixtures/*.svbackup with the APP's own backup code, so the extension's tests
 * prove it opens files the phone really writes. Run from the app folder:
 *
 *   cp extension/scripts/generate-fixtures.app-test.ts __tests__/zz-extension-fixtures.test.ts
 *   npx jest __tests__/zz-extension-fixtures.test.ts
 *   rm __tests__/zz-extension-fixtures.test.ts
 */
jest.mock('../modules/vault-autofill', () => ({
  deriveKeyPbkdf2Native: async () => null,
  deriveKeyArgon2idNative: async () => null,
}));
jest.mock('expo-crypto', () => require('./support/expoCryptoMock'));

import fs from 'fs';
import path from 'path';
import {
  createBackupKeyMaterial,
  encryptBackup,
  encryptBackupWithKey,
} from '../src/backup/backupCrypto';
import { buildBackupPayload as buildPayload } from '../src/backup/backupData';

const OUT = path.resolve(__dirname, '../extension/test/fixtures');
const PASSWORD = 'correct horse battery staple';
const OTHER_PASSWORD = 'a different backup password';
const T = '2026-12-01T10:00:00.000Z';

const base = (id: string, label: string, extra: Record<string, unknown> = {}) => ({
  id,
  label,
  tags: [],
  pinned: false,
  createdAt: T,
  updatedAt: T,
  ...extra,
});

const entries = [
  {
    summary: base('secret_github', 'GitHub', {
      kind: 'login',
      username: 'octo@example.com',
      websites: ['github.com'],
      hasTotp: true,
      tags: ['work'],
      collection: 'Dev',
      pinned: true,
      notes: 'Personal account',
    }),
    secret: 'gh-pässwörd-🔑',
    secretFields: [],
    totp: 'otpauth://totp/GitHub:octo?secret=JBSWY3DPEHPK3PXP&issuer=GitHub',
    history: [{ value: 'old-password', replacedAt: T }],
  },
  {
    summary: base('secret_aws', 'AWS console', {
      kind: 'login',
      username: 'admin',
      websites: ['signin.aws.amazon.com'],
      hasTotp: true,
      codeOnly: true,
    }),
    secret: '',
    secretFields: [],
    totp: 'otpauth://totp/AWS:admin?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=6&period=30',
    history: [],
  },
  {
    summary: base('secret_insta', 'Instagram app', {
      kind: 'login',
      username: 'insta_user',
      websites: ['com.instagram.android'],
      appCerts: { 'com.instagram.android': ['A'.repeat(43)] },
    }),
    secret: 'insta-pass',
    secretFields: [],
    totp: null,
    history: [],
  },
  {
    summary: base('secret_card', 'Visa', {
      kind: 'card',
      fields: [{ key: 'holder', label: 'Name on card', value: 'Octo Cat' }],
      secretFieldKeys: ['cvv'],
    }),
    secret: '4111111111111111',
    secretFields: [{ key: 'cvv', label: 'Security code', value: '123' }],
    totp: null,
    history: [],
  },
  {
    summary: base('secret_legacy', 'Old login without kind', { username: 'legacy', websites: ['example.org'] }),
    secret: 'legacy-pass',
    secretFields: [],
    totp: null,
    history: [],
  },
  {
    summary: base('secret_passkey', 'example.com passkey', {
      kind: 'passkey',
      fields: [
        { key: 'rpId', label: 'Site', value: 'example.com' },
        { key: 'credentialId', label: 'Credential', value: 'Y3JlZA' },
        { key: 'userHandle', label: 'User handle', value: 'dXNlcg' },
      ],
    }),
    secret: 'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg',
    secretFields: [],
    totp: null,
    history: [],
  },
];

test('write extension fixtures', async () => {
  const payload = JSON.stringify(buildPayload(entries as never, '1.1.0', new Date(T)));
  fs.mkdirSync(OUT, { recursive: true });
  const write = (name: string, text: string) => fs.writeFileSync(path.join(OUT, name), `${text}\n`);

  write('manual-v1.svbackup', await encryptBackup(payload, PASSWORD, 100_000));
  write(
    'manual-v2-argon2id.svbackup',
    await encryptBackup(payload, PASSWORD, { kdf: 'argon2id', argon2: { t: 1, m: 1024, p: 1 } }),
  );
  // Automatic backups: one derived key and salt, a fresh IV per file.
  const material = await createBackupKeyMaterial(PASSWORD, 100_000);
  write('SecretVault-auto-2026-12-01-1000.svbackup', await encryptBackupWithKey(payload, material));
  const smaller = JSON.stringify(buildPayload(entries.slice(0, 2) as never, '1.1.0', new Date(T)));
  write('SecretVault-auto-2026-12-02-1000.svbackup', await encryptBackupWithKey(smaller, material));
  write('other-password-v1.svbackup', await encryptBackup(payload, OTHER_PASSWORD, 100_000));
});
