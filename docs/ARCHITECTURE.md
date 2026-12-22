# Architecture

## Overview

Secret Vault is an Expo React Native app built around a local-only storage model.

The app separates:

- secret values
- secret metadata
- app settings
- UI/state orchestration

This separation is intentional and should be preserved.

## Data model

### Secret values (`expo-secure-store`, keychain service `local-secret-vault`)

Per entry, read only when needed (reveal, copy, edit, autofill mirror, backup):

- `secret.<id>`: primary value (password, card number, Wi-Fi password, API key, SSH key, bank account/IBAN, note body,
  passkey PKCS#8 private key)
- `fields.<id>`: secret template and custom hidden fields (CVV, PIN, SSH passphrase, custom hidden values, ...)
- `totp.<id>`: otpauth URI
- `history.<id>`: up to 10 previous primary values
- `attkeys.<id>`: the AES keys of its attached files, by attachment id

Also `local-secret-vault.autoBackupKey` (derived automatic-backup key, see AGENTS.md) and
`local-secret-vault.gate*` (vault password verifier, see `docs/VAULT_PASSWORD.md`).

Attached files are ciphertext in `documentDirectory/.attachments/`, too large for secure storage.

### Secret metadata (index `local-secret-vault.index`, `SecretSummary` in `src/types.ts`)

All fields after `updatedAt` are optional so older records keep loading:

- `id`, `label`, `notes`, `tags`, `collection`, `pinned`, `createdAt`, `updatedAt`
- `kind`: `login | card | wifi | apiKey | sshKey | bank | identity | note | secret | passkey` (missing = inferred)
- `deletedAt`: optional ISO timestamp when soft-deleted into Recently Deleted (`TrashScreen`, auto-purged after 30 days; excluded from active `entries`, autofill, passkey sync, search, and health checks)
- `username`, `websites` (domains or Android package names), `appCerts`
  (package -> signing-cert SHA-256 hashes, "verified apps")
- `fields`: non-secret template fields (card holder, expiry, SSID; for passkeys rp id,
  user, credential id, user handle and the binding: `origin` or `appPackage` + cert)
- `secretFieldKeys`, `hasTotp`, `historyCount`: flags for what exists in secure storage
- `codeOnly`: a login saved for its 2FA code only (no password; only with `hasTotp`). The list's
  copy button copies the code, detail hides the password row, health skips it, and native
  autofill offers it for 2FA fields only (`hasPassword: false` in the native index; not mirrored
  to iOS)
- `attachments`: id, name, type, size and date of attached files (never their keys)
- `healthIgnored`: dismissed password-health warnings, cleared when the password changes
- `passwordChangedAt`, `lastViewedAt`, `lastCopiedAt`, `lastAutofilledAt`

The index drives list rendering, search, tag/collection filters, sorting and password
health; it never holds secret values. `vaultStorage.ts` caches the parsed index in memory.

### Settings (AsyncStorage `local-secret-vault.settings`, `VaultSettings`)

Stored separately from vault data, sanitized on load (`settingsStorage.ts`):

- `lockTimeout` (immediate, 15s, 30s, 60s; default immediate)
- `clipboardTimeout` (15s, 45s, 90s; default 45s)
- `requireAuthOnReveal` (default on)
- `blockScreenshots` (default on)
- `autofillEnabled` (default off), `autofillCopyTotp` (on), `autofillOfferSave` (on),
  `autofillCards` (off, Android)
- `expiryReminders` (default off)
- `autoBackupEnabled` (default off; onboarding turns it on for new installs)

Other AsyncStorage data: `local-secret-vault.autoBackupStatus` (no secrets) and `ui.*` flags
(`src/storage/uiPrefs.ts`: onboarding done, dismissed tips).

## Main modules

### `src/vault/VaultProvider.tsx`

This is the operational core of the app.

Responsibilities:

- load initial entries
- load initial settings
- manage warning state
- apply lock timing
- manage undo-delete state
- manage clipboard ownership and clearing
- expose actions to screens

### `src/storage/vaultStorage.ts`

Responsibilities:

- read/write metadata index
- read/write per-secret secure values
- normalize older records when new metadata fields are added

### `src/storage/settingsStorage.ts`

Responsibilities:

- persist settings locally
- provide defaults
- normalize stored settings

### Feature modules (Dec 2026)

- `src/import/`: pure parsers and planning for other apps' exports; `VaultProvider`
  holds the parsed file only in a ref (`previewImport` / `commitImport`)
- `src/backup/` + `src/vault/autoBackupController.ts` + `src/vault/useAutoBackup.ts`:
  encrypted backup format (v1 PBKDF2-SHA256 600k and v2 Argon2id + AES-256-GCM), automatic backups
  (dirty flag, 45 s debounce, on background, newest 5 and one older kept) into a SAF folder (Android) or a
  security-scoped bookmarked folder / `Documents/Backups` fallback (iOS)
- `src/vault/passkeys.ts`: `passkey` entries mirrored to/from the native Credential Manager (Android 14+)
  and AutoFill Credential Provider (iOS 17+) providers, including passkey replacement deduplication;
  native passkeys are synced into the vault before the native store is cleared
- `src/vault/appCerts.ts`: signing-certificate hashes per app package ("verified apps")
- `src/onboarding/` + `src/screens/onboarding/`: first-run flow, gated by `uiPrefs`
- `modules/vault-autofill/`: Android autofill service, Credential Manager provider
  (passwords + passkeys), app signing-cert checks, Wi-Fi join; see `docs/PASSKEYS.md`

### Config plugins (`plugins/`, run on `expo prebuild`)

- `withDesktopWindowing.js`: density/fontScale config changes for desktop-mode moves
- `withReleaseSigning.js`: release signing from `~/.gradle/gradle.properties`
- `withModernDialogs.js`: Material 3 theme for `Alert.alert` dialogs on Android
- `withReleaseNoNetwork.js`: writes `android/app/src/release/AndroidManifest.xml`
  removing `INTERNET` and `SYSTEM_ALERT_WINDOW` from release builds (debug keeps them for
  Metro); `app.config.js` also blocks the legacy storage permissions in all builds
- `withIosAutofill.js` (`IOS_AUTOFILL=1`), `withIosWifiJoin.js` (`IOS_WIFI_JOIN=1`): opt-in
  iOS capabilities, added by `app.config.js`

Leaving the app on purpose (system settings, pickers, share sheet) goes through
`noteLeavingApp()` or an action that sets the same marker, so the vault gets a short lock
grace instead of locking under the "immediately" timeout.

## Screen design

### Vault List

- browse-oriented
- no secret values loaded by default
- filters and sorting live here

### Secret Detail

- secret-specific actions
- reveals, copy, pin, delete, edit

### Secret Editor

- single-purpose create/edit form

### Settings

- user-controlled security and UX behavior

### Other screens

- `Backup` (manual export/restore with PBKDF2 v1 or Argon2id v2, automatic backups, orphaned-secret recovery),
  `Import` (other apps' exports including custom hidden fields and SSH/bank items), `Trash` (30-day Recently Deleted),
  `PasswordGenerator`, `PasswordHealth` (weak/common/reused/old passwords, expiring cards, old API keys),
  `Duplicates`, `TotpScan` (2FA QR, Google Authenticator exports), `TotpImport` (review), `Onboarding`
  (first run), `VaultPassword`, `MovePhone`, `EmergencySheet`

## Security notes

- This app does not claim hardware-grade custom cryptography
- It relies on Expo-supported local secure storage
- Real validation must happen in native builds, not only Expo Go

## Change guidelines

When changing the data model:

- keep backward compatibility
- normalize older records
- avoid introducing migrations that break existing local data

When changing secret flows:

- prefer reading the secret only when needed
- do not move secret values into general list state unnecessarily

When changing settings:

- keep defaults explicit
- persist changes immediately
- document behavioral implications in the UI when relevant
