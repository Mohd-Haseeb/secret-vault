# Release Guide

## Current reality

The app is production-shaped, but some security-sensitive behaviors still need validation in real native builds.

## Before any release

### Technical checks

```bash
source ~/.nvm/nvm.sh
nvm use
npx tsc --noEmit
npx jest
npx expo-doctor
```

### Manual checks

- create secret
- edit secret
- reveal secret
- copy and paste
- clipboard auto-clear
- delete and undo
- pin/unpin
- search
- tag filter
- collection filter
- sorting
- lock timeout
- auth-on-reveal toggle
- screenshot blocking toggle
- fully close and reopen the app (vault starts locked and prompts)
- autofill: enable in Settings, pick Secret Vault as the system autofill service, turn on Chrome's
  "Autofill using another service" (Settings shows the step), sign in to a site in Chrome
  (normal and incognito) and an app; check the prompt names the site/app
- autofill: "Use a different autofill service" switches back to Google Password Manager
- autofill: edit/delete a login and confirm suggestions update
- password generator and strength meter
- backup: export a backup, "Check file without restoring" shows the right entry count, delete
  an entry and restore the file (the entry comes back); restore an automatic backup file too
- restart the Android device and reopen the app
- verify previously saved secrets still load after reboot

## Expo Go warning

Expo Go is not sufficient for final security validation.

Use real builds for:

- auth-on-reveal
- screenshot blocking
- production signing behavior

## Local Android builds (no EAS)

Android builds run locally with Gradle:

```bash
npm run build:android:dev:arm64   # "Secret Vault Dev" APK for USB testing
npm run build:android:release     # signed APK, real app id
npm run build:android:bundle      # signed AAB for Google Play
```

`scripts/build-android.sh` regenerates `android/` from the app config on every run
(`expo prebuild --clean`). `android/` is generated output: never keep anything
in it that can't be regenerated.

The dev variant (`APP_VARIANT=dev`) uses the id `com.gravityinfinite.secretvault.dev`, so it
installs alongside the Play build without replacing it or touching its vault.

Release-type builds (all three above) have no network access: `plugins/withReleaseNoNetwork.js`
removes `INTERNET` and `SYSTEM_ALERT_WINDOW` in a release-only manifest, and `app.config.js`
blocks the legacy storage permissions. Debug builds (`expo run:android`) keep `INTERNET` for
Metro. Check a release APK with:

```bash
"$(ls -d "$ANDROID_HOME"/build-tools/* | tail -1)/aapt" dump permissions android/app/build/outputs/apk/release/app-release.apk
```

Install on a USB-connected phone:

```bash
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

### Signing

- `plugins/withReleaseSigning.js` adds the release signing config on every prebuild.
- Credentials live in `~/.gradle/gradle.properties` (`SECRETVAULT_RELEASE_STORE_FILE`,
  `SECRETVAULT_RELEASE_STORE_PASSWORD`, `SECRETVAULT_RELEASE_KEY_ALIAS`,
  `SECRETVAULT_RELEASE_KEY_PASSWORD`), never in the repo.
- The upload keystore lives at `~/.android-signing/secret-vault-upload.jks`, outside the
  project. Keep an offline backup of it and its password.
- Google Play uses Play App Signing, so this is only the *upload* key. If it is lost,
  request an upload key reset in Play Console → Test and release → App integrity.
- Bump `android.versionCode` in `app.json` before every Play upload.

## Crash insights (no network in the app)

The app never sends crash reports itself (release builds have no `INTERNET`).
Instead:

- **Android: Play Console → Android vitals → Crashes and ANRs.** Collected by
  Android / Play services for Play installs whose users share usage & diagnostics.
  Kotlin/Java traces are deobfuscated automatically (minified builds put
  `mapping.txt` in the AAB). Native traces are symbolicated from the debug
  symbols `plugins/withNativeDebugSymbols.js` adds to the AAB (`SYMBOL_TABLE`). An
  uncaught JS error shows up as a `JavascriptException` with a minified JS stack.
- **iOS: Xcode → Window → Organizer → Crashes** (and App Store Connect), from
  users who share analytics with developers; TestFlight testers can send crash
  feedback.
- **Local diagnostic report** (`src/diagnostics`): Settings → About → "Share
  diagnostic report" puts recent scrubbed errors (including handled ones Play
  never sees) in the share sheet. To read a JS stack from it, use the source map
  `scripts/build-android.sh` saves for each build:
  `npx metro-symbolicate dist/sourcemaps/android-bundle-<version>-<code>.map < stack.txt`
  (only the matching version's map gives correct lines; keep the maps of every
  version you ship, they're gitignored under `dist/`).

## iOS builds

iOS builds run on GitHub Actions macOS runners (`.github/workflows/build-ios.yml`),
since local iOS builds need macOS and Xcode.

iOS automatic backups write to the app's `Documents/Backups` folder. app.json sets
`UIFileSharingEnabled` and `LSSupportsOpeningDocumentsInPlace` so it shows in the Files app
(On My iPhone > Secret Vault). Confirm on a real device that the folder appears and that a
restore from there works.

## EAS notes (optional)

Project files already exist:

- `eas.json`
- `app.json`

If Apple Developer access becomes available:

```bash
source ~/.nvm/nvm.sh
nvm use
npx eas-cli login
npx eas-cli project:init
npx eas-cli build -p ios --profile preview
```

## Android suggestion

If iOS signing is blocked by Apple Developer membership, Android should be the first real build target for production-style validation.

## Android reboot and persistence check

For the Android installed build, explicitly verify:

- saved secrets still appear after a full device restart
- secret values can still be revealed after restart
- settings persist across restart
- auth-on-reveal still prompts through the device's configured unlock method

## Release checklist

Play Console listing, App content answers and store images: `docs/PLAY_STORE.md`.

- verify README accuracy
- verify bundle identifier and app metadata
- verify no secrets are committed
- verify screenshots and auth behavior in real build
- verify settings persist across restarts
- verify old local metadata still loads correctly
- verify the release APK/AAB declares no `INTERNET` permission
