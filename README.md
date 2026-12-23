# Secret Vault Mobile

Local-only secret manager built with Expo, React Native, and TypeScript.

This app is designed for personal secret storage on-device. It does not use a backend, user
accounts, or cloud sync, and release Android builds don't even have the `INTERNET` permission.
Secret values are stored locally with `expo-secure-store`, while list metadata and app settings
are kept on-device as local app data.

## What the app does

- Stores secrets only on the device, keeping secret values separate from list metadata
- Vault browsing: search, tag and collection/folder filters, sorting, pinned entries; a
  sidebar + grid layout on tablets and desktop windows
- Entry templates: login, payment card, Wi-Fi (QR code, share as image, join on this phone),
  API key, SSH key, bank account, ID document, secure note, plain secret; passkeys appear as their
  own entries
- Attached files on any entry (encrypted, included in backups), recovery codes on logins
- Optional vault password, so the phone's PIN alone can't open the vault
- Logins: username, websites/apps, password generator, strength meter
- 2FA codes (scan the QR code), password history (last 10), password health check
  (weak, common, reused; old ones for information), last viewed / copied / autofilled
- Reveal, copy (clipboard auto-clear), edit, pin, delete with confirm + undo
- Android autofill (opt-in): suggests matching logins in apps and websites (dropdown and
  keyboard suggestions), offers to save new logins, fills 2FA codes, and binds apps to their
  signing certificate; every fill asks for your fingerprint or screen lock. Payment cards have
  their own switch. In Chrome, also turn
  on Settings → Autofill services → "Autofill using another service" (the app links to it)
- Passkeys and passwords in Android's sign-in sheet (Android 14+, with Autofill on)
- Encrypted backup & restore, plus automatic encrypted backups to a folder you pick
- Import from Chrome/Google, Apple Passwords, Bitwarden, 1Password, LastPass, KeePass(XC),
  Proton Pass or a generic CSV; 2FA codes from Google Authenticator's export QR codes
- Guided move to a new phone, printable emergency sheet
- Opt-in reminders before cards and ID documents expire
- Quick Settings tile and launcher shortcuts (Android), first-run onboarding
- iOS AutoFill extension and Wi-Fi join behind build flags (see `app.config.js`)

## Settings

Stored locally (`src/storage/settingsStorage.ts`):

- lock timeout (immediately, 15 s, 30 s, 60 s)
- clipboard clear timeout (15 s, 45 s, 90 s)
- require auth on reveal
- block screenshots
- autofill on/off, copy 2FA code after autofill, offer to save new logins, fill payment cards
- automatic backups on/off
- expiry reminders on/off
- appearance: system, light or dark; wallpaper colours on Android 12+
- vault password (kept in secure storage, not with the settings)

## Security model

This app aims to be local-only and simple, but it is important to be precise about what that
means. The full model, including the opt-in changes (autofill, passkeys, backups, import), is in
[AGENTS.md](AGENTS.md#security-model).

- There is no backend, account, or sync service, and no network code.
- Secret values are stored using `expo-secure-store`; metadata (labels, tags, collection, pins,
  timestamps, flags) lives in a separate index.
- Reveal-related actions can require device authentication.
- The vault starts locked on cold start (when device auth is available) and locks again after
  the lock timeout.
- Clipboard content is auto-cleared after a configurable timeout if it still holds the copied
  secret, and at once when you lock the vault yourself.
- Screenshot blocking is wired through `expo-screen-capture`.

## Backups and import

Backups create a second high-value artifact outside the vault, so they are always encrypted
with a backup password (PBKDF2-SHA256, 600,000 iterations, AES-256-GCM). They can be made by
hand or automatically into a folder you pick (Android) or `Documents/Backups` (iOS); the app
itself never uploads anything. A forgotten backup password can't be recovered. Importing from
another password manager reads its unencrypted export once and reminds you to delete that file.

## Important limitations

- Expo Go does not represent production-native behavior: autofill, passkeys, auth-on-reveal and
  screenshot blocking need a native build.
- Real iOS installs need Apple Developer Program membership.
- Passkeys and verified apps are Android-only; passkey interop with real sites is unverified
  until tested on a device (`docs/PASSKEYS.md`).

## Prerequisites

- Node.js 24 (the `.nvmrc` version; Expo SDK 58 supports `^22.13 || ^24.3 || >=26`)
- `npm`, Expo tooling via `npx`
- Android: Android SDK + JDK for local Gradle builds
- iOS: Apple Developer Program membership for signed builds

## Local setup

From the project root:

```bash
source ~/.nvm/nvm.sh
nvm use
npm install
npx tsc --noEmit
npx jest
npm start
```

## Android builds

Android builds run locally, no EAS needed:

```bash
npm run build:android:dev:arm64
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

`android/` and `ios/` are generated by `expo prebuild --clean`; native changes go in
`plugins/` or `modules/`. See [docs/RELEASE.md](docs/RELEASE.md) for signing, Play uploads
and the release checklist.

## iOS builds

iOS builds run on GitHub Actions (`.github/workflows/build-ios.yml`); `eas.json` is optional.
The AutoFill extension (`IOS_AUTOFILL=1`) and Wi-Fi join (`IOS_WIFI_JOIN=1`) need their
capabilities on the App ID first.

## Project structure

```text
secret-vault/
├── App.tsx                 root navigation, lock overlay, undo banner
├── app.json, app.config.js Expo config (+ dev variant and iOS build flags)
├── plugins/                config plugins (signing, no-network release, dialogs, iOS)
├── modules/vault-autofill/ local Expo module: Android autofill, passkeys, tile; iOS bridge
├── targets/autofill/       iOS AutoFill Credential Provider extension
├── modules/system-colors/  Android 12+ wallpaper colours
├── extension/              companion Chrome and Firefox extension (its own npm project, see its README)
├── scripts/                local Android build script
├── docs/                   architecture, design, roadmap, release, passkeys
├── __tests__/              Jest tests
└── src/
    ├── backup/             encrypted backup format
    ├── components/         UI primitives (ui/) and feature components
    ├── import/             parsers for other apps' exports
    ├── layout/             window size classes
    ├── navigation/         routes and deep links
    ├── onboarding/         first-run gate and logic
    ├── screens/            vault list, detail, editor, settings, backup, import, ...
    ├── storage/            vault index + secure values, settings, backup status, UI prefs
    ├── utils/
    ├── vault/              VaultProvider, store, templates, TOTP, health, passkeys
    ├── theme.ts
    └── types.ts
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the data model and module map.

## Backlog

See [docs/ROADMAP.md](docs/ROADMAP.md). Main open items: on-device checks of the features marked
unverified there, a first signed iOS build, and passkeys on iOS.
