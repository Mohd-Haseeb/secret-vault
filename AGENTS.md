# AGENTS.md

This repository is a local-only secret manager mobile app built with Expo, React Native, and TypeScript.

## Product summary

- App name: `Secret Vault`
- Goal: store secrets locally on-device with a simple, privacy-first UX
- No backend
- No user accounts
- No cloud sync
- Data leaves the app only as password-encrypted backup files (manual, or automatic to a folder
  the user picks) or what the user hands to the OS (Wi-Fi join, share sheet); other apps'
  exports can be imported once, and encrypted changes files from the companion Chrome
  extension are applied after review (see Security model)

## Current architecture

- `App.tsx`
  - root navigation
  - safe area setup
  - global lock overlay
  - global undo banner
- `src/vault/VaultProvider.tsx`
  - the core only: state, shared refs, index load, lock/unlock, auth gates
    (`ensureAccess`/`ensureStrongAccess`), settings application, the stable `actions` context
  - composes domain hooks in `src/vault/provider/`; each takes a `core: VaultCore`
    (`provider/types.ts`: refs, setters, gates) and returns stable actions: `useActivity`,
    `useUndoBuffer`, `useClipboard`, `useRevealActions`, `useAutofillSync`, `usePasskeySync`
    (sync-before-wipe), `usePendingSaves` (one-tap saves), `useEntryActions`, `useMergeEntries`,
    `usePasswordHealth`, `useBackupActions`, `useImportActions`, `useWifiActions`,
    `useIndexRecovery`, `useAutofillActions`, `useBrowserChanges` (changes from Chrome),
    `useVaultGate` (vault password), `useHealthIgnored`, `useTotpImport`, `useAttachments`, `useCardAutofill`,
    `useExpiryReminders`. Pure helpers in `provider/helpers.ts`, lazy
    module loaders in `provider/lazyModules.ts`. Hooks `lockNow` needs (activity, undo, import
    preview) are called before it. Add new actions as a hook there, not inline in the core
- `src/storage/vaultStorage.ts`
  - local secret persistence
  - secret metadata index
  - per-secret value storage in `expo-secure-store`
- `src/storage/settingsStorage.ts`
  - persisted app settings via local storage
- `src/layout/responsive.ts`
  - window size classes (compact < 600, medium 600–839, expanded >= 840)
  - drives tablet / Android desktop-windowing layouts; based on window size, not device
- `plugins/withDesktopWindowing.js`
  - declares density/fontScale config changes so text survives desktop-mode display moves
- `src/components/app/DisplayRemount.tsx`
  - remounts the navigator (its state is kept) and the lock screen when the density or font size
    changes, because React Native keeps the old text measurements. Waits while the vault is locked
    or a screen in `TYPED_INPUT_ROUTES` is open: add new screens that hold typed input there, and
    to `PENDING_SAVE_HOLD_ROUTES` in `PendingSaveSheet.tsx`
- `src/utils/pickPhoto.ts`
  - iOS only: the system photo picker (`expo-image-picker`), since the document picker shows only
    Files. Excluded from Android autolinking in `package.json`; app.json lists its config plugin
    only to keep `RECORD_AUDIO` out (Expo runs the plugin even when it isn't listed)
- `plugins/withReleaseSigning.js`
  - adds Android release signing on every prebuild (credentials from `~/.gradle/gradle.properties`)
- `plugins/withReleaseNoNetwork.js`
  - writes `android/app/src/release/AndroidManifest.xml` removing `INTERNET` and
    `SYSTEM_ALERT_WINDOW` from release builds (release APK, Play bundle, dev-variant APK);
    debug builds keep them for Metro
- `plugins/withBackupExclusions.js`
  - excludes the Keystore-bound stores (`SecureStore`, `secret_vault_autofill*`,
    `secret_vault_clipboard`) and AsyncStorage from Android Auto Backup and device-to-device
    transfer (their keys never move, so restored ciphertext would look like a corrupt vault);
    replaces expo-secure-store's own rules (`configureAndroidBackup: false`). The vault moves
    between phones only through its own encrypted backups
- `plugins/withNativeDebugSymbols.js`
  - native debug symbols (`SYMBOL_TABLE`) in release builds, for Play Console crash traces
- `plugins/withModernDialogs.js`
  - Material 3 theme for Android `Alert` dialogs (destructive confirmations go through
    `useConfirm()` in `src/components/ui/confirm.ts`: its confirm is a no-op if the vault locked
    after the dialog opened, since a native Alert can't be dismissed on lock)
- `plugins/withIosWifiJoin.js`
  - Hotspot Configuration entitlement, only with `IOS_WIFI_JOIN=1`
- `modules/vault-autofill/`
  - local Expo module. Android: `AutofillService` (fill, save prompt, inline keyboard
    suggestions, 2FA fill), auth activity, encrypted native store, Quick Settings tile,
    launcher shortcuts, sensitive clipboard, native PBKDF2 and Argon2id (Bouncy Castle). iOS:
    sensitive clipboard, native PBKDF2 (no native Argon2id, see Encrypted backup), the
    security-scoped backup folder picker, and the credential-store bridge (only active with
    `IOS_AUTOFILL=1`)
  - `index.ts` is the JS API; every function no-ops safely on web, Expo Go and Jest
- `targets/autofill/` + `plugins/withIosAutofill.js`
  - iOS AutoFill Credential Provider extension (built only with `IOS_AUTOFILL=1`)
- `src/vault/templates.ts`
  - entry kinds (login, card, wifi, apiKey, sshKey, bank, identity, note, secret) and their fields
- `src/import/`
  - CSV parser (`csv.ts`), format detection + mapping (`formats.ts`), duplicate/label planning
    (`plan.ts`); pure functions, used lazily by `VaultProvider.previewImport/commitImport`
- `src/onboarding/`, `src/screens/onboarding/`
  - first-run flow (`Onboarding` route). `OnboardingGate` opens it after unlock when the
    `onboardingCompleted` uiPrefs flag is unset and the vault is empty (`logic.ts`); existing
    users are marked complete silently. Settings → About → "Show welcome again" reruns it
- `src/diagnostics/`
  - local, scrubbed error log (global handler, unhandled rejections, console.error/warn),
    installed first in `index.ts`; shared only via Settings → About (see Security model)
- `src/vault/totp.ts`, `src/vault/health.ts`, `src/backup/`
  - 2FA codes, password health, encrypted backup format (`src/backup/verify.ts`: password and
    file checks)
- `src/vault/commonPasswords.ts`, `src/vault/passphrase.ts`, `src/vault/data/`
  - bundled offline data (generated by `scripts/generate-*.js`), lazy-loaded
- `src/vault/duplicates.ts`, `src/vault/labels.ts`, `src/vault/backupReminder.ts`
  - duplicate detection, labels for auto-saved logins, backup reminder scheduling (pure)
- `src/navigation/`
  - route types and `secretvault://` deep links
- `src/vault/contract.ts`
  - `VaultState` and `VaultActions`, the shapes screens code against
  - components read state with `useVaultState(selector)` (re-renders only when the selected
    slice changes; `src/vault/store.ts`) and actions with `useVaultActions()` (stable).
    `useVault()` returns both but re-renders on every change; keep it out of screens
- `src/storage/vaultStorage.ts` caches the parsed metadata index in memory (it is the only
  writer); bulk secret reads use `mapWithConcurrency` from `src/utils/async.ts`
- `src/theme.ts`
  - light and dark palettes (same tokens), text styles per scheme, spacing, radius, layout
- `src/materialYou.ts` + `modules/system-colors/`
  - Android 12+: maps the wallpaper's tonal palettes onto `ThemeColors`, moving tones until they
    meet the brand contrast rules. On by default; Settings → Appearance turns it off
    (AsyncStorage `ui.wallpaperColors`). iOS and older Android keep the brand colours. A new
    colour token needs a mapping here
- `src/theming.tsx`
  - `ThemeProvider` (Settings → Appearance: System/Light/Dark, AsyncStorage `ui.appearance`,
    applied with `Appearance.setColorScheme`), `useTheme()`, `makeStyles()`, `ForcedTheme`.
    `makeStyles` caches per `Theme` object: never cache colours by light/dark alone
    Components never import colours from `theme.ts`; see `docs/DESIGN.md`
- `src/components/ui/`
  - design-system primitives (Section, ListRow, Button, TextField, Sheet, ...); see
    `docs/DESIGN.md` before changing UI
- `scripts/build-android.sh`
  - local Android builds (`dev` variant, signed `release` APK, Play `bundle`)
- `fastlane/metadata/android/en-US/`, `scripts/store-assets/`, `docs/PLAY_STORE.md`, `docs/PRIVACY.md`
  - Play listing text and images (regenerated from device captures), console answers, privacy
    policy. Keep them in step with features and with the Security model
- `src/screens/VaultListScreen.tsx`
  - main vault browsing screen
  - sidebar + entry grid on expanded windows
  - search, sort, tag filter, collection filter
- `src/screens/SecretDetailScreen.tsx`
  - reveal, copy, edit, pin, delete
- `src/screens/SecretEditorScreen.tsx`
  - create and edit form
- `src/screens/SettingsScreen.tsx`
  - security and UX settings

## Security model

- Secret values are stored locally in `expo-secure-store`
- Metadata is stored locally as app-managed index data
- Reveal-related actions can require device auth depending on settings and runtime support
- Clipboard auto-clear is supported. On Android the native copy also schedules an
  AlarmManager backstop so the clear survives process death; only the deadline is stored,
  never the text or a hash. Android hides the clipboard from background apps, so a clear that
  runs in the background can't check the clip is still ours and clears blind
- Locking wipes a copied value at once, except when iOS locks because the app was left
  (`lockOnLeaving`): the copy stays for the app it was made for, and iOS removes it at the clipboard
  timeout itself (`expirationDate`). Wiping it there made copied passwords impossible to paste
- Screenshot blocking is wired with `expo-screen-capture`
- The vault starts locked on cold start when device auth is available, and locks again after
  leaving the foreground per the lock timeout (measured by timestamps, not JS timers)
- iOS `inactive` (Control Center, a permission alert, the app switcher) is not leaving: only
  `background` locks or starts the timeout. While `inactive` the app is covered natively
  (`enableAppSwitcherProtectionAsync`), plus `PrivacyCover` when Reduce Transparency is on

### Vault password (optional): an explicit, user-requested change to the model

Full design in `docs/VAULT_PASSWORD.md`. In short:

- Settings → Vault password. While it's on, the phone's PIN, pattern or password is never
  accepted: unlocking, every gated action and Android autofill take a fingerprint or face enrolled
  when it was turned on, or the vault password
- It is an access gate, not a second layer of encryption. No reset, not in backups
- `ensureAccess` / `ensureStrongAccess` handle it; never call `expo-local-authentication` directly.
  Native code goes through `VaultAuthenticator`, never its own `BiometricPrompt`
- A record that can't be read keeps the vault locked. A failed autofill update must not
- Sending the verifier to native on load uses `'keep'`: re-creating the biometric key there would
  trust fingerprints added since
- iOS: autofill is turned off while it's on (the extension only knows the phone's own prompt);
  checked again on every launch
- iOS: after five wrong tries the lock screen offers to erase everything (`useEraseVault`), because
  the Keychain outlives the app. Anything new that stores data must be covered by `eraseVaultStorage`
- Never start a gated action from inside an open sheet on iOS: close it first, or the password
  prompt can't appear

### Recently deleted (trash)

- Deleting an entry is a soft delete: its index entry gets `deletedAt` and its values stay
  encrypted on the device, unchanged, for 30 days (`TRASH_RETENTION_MS`) in Settings →
  Recently deleted, where it can be restored or deleted permanently
- Trashed entries are excluded from the vault list, search, autofill (removed from the native
  mirror on delete), passkeys (native copy removed, tombstoned), 2FA codes, password health,
  duplicates and backups (manual and automatic)
- Purged (values and index entry) after 30 days, on load (`purgeExpiredTrash`), or at once by
  "Delete permanently" / emptying the trash
- Superseded passkeys (a new passkey for the same rp, user handle and binding arriving from the
  native store) go to Recently deleted too, tombstoned first so the sync can't revive them;
  they are never deleted outright
- Delete confirmations say the entry moves to Recently deleted for 30 days, and never name it

### Autofill (Android): an explicit, opt-in change to the model

When the user turns on Settings → Autofill, login entries (those with a username or
websites) are **copied** into a second on-device store owned by the native autofill module:

- encrypted with a non-exportable Android Keystore AES-256-GCM key
- metadata (label, username, websites) and passwords encrypted separately, so matching never
  decrypts passwords
- every fill requires device auth (biometric or screen lock, or the vault password when one is
  set), regardless of the in-app
  "require auth on reveal" setting; devices without a screen lock can't use autofill
- code-only logins are mirrored with an empty password and `hasPassword: false` in the native
  index: offered for 2FA fields only, never in password fills, the "Search Secret Vault…" picker
  or the Credential Manager password list. They are not mirrored to iOS
- matching is exact-domain-or-subdomain for websites and exact package name for apps; when a
  non-browser app reports a web domain (embedded WebView), the prompt names that app too
- `websites` mixes domains and package names untyped; each value is classified with
  `isAppPackage` (`src/components/entry/sites.ts`, ported to Kotlin in `CredentialMatcher.kt` and
  to Swift; keep the lists identical) and any `appCerts` key is always an app. Web requests match
  only domain values, app requests only app values: an app id never matches a web domain
- the domain matched is the one of the frame holding the password (or 2FA) field, never a
  parent page's; a field outside any frame falls back to the page's domain only in a known
  browser (`StructureParser.KNOWN_BROWSERS`), and only when it reports exactly one domain. In
  other apps such a field is native and is matched by package
- "Search Secret Vault…" lists matching logins first and asks before filling a login into a
  site/app it isn't saved for
- app matching is bound to the app's signing certificate ("verified apps"): choosing an app in
  the editor ("Choose an app", installed launcher apps via a `<queries>` launcher intent, no
  QUERY_ALL_PACKAGES) stores the SHA-256 (base64url) of its current signers in the entry's
  optional `appCerts` metadata (package -> hashes), mirrored into the native encrypted metadata.
  A fill into an app with stored certs is offered only if the app's current signers (or a
  signing-lineage ancestor) still match; a mismatch is never filled, even from "Search Secret
  Vault…". Legacy entries (package name only) get a one-time "Remember this app?" dialog after
  device auth; accepting stores the cert natively and queues an event that JS consumes
  (`consumeVerifiedAppEvents`, applied with the usage events). TOFU caveat: the first cert seen
  is trusted, so a sideloaded impostor installed before the real app is accepted at that
  moment; the Credential Manager sign-in sheet enforces stored certs but has no remember
  dialog. Web-domain matching is unchanged. `appCerts` is optional and additive in metadata and
  backups (invalid values dropped on restore)
- turning autofill off wipes the native store and its key, and a native "enabled" flag
  (`setAutofillOptions({ enabled })`) makes the service offer and capture nothing even while
  Android still has it selected; if the wipe fails (`clear()` rejects), the switch stays on
- the native "enabled" flag defaults to off (fails closed on a fresh install or lost prefs); JS
  sends it on every load and `replaceAll` turns it on
- corruption handling is granular and only on proof (`AutofillStore.kt`): a bad per-entry blob
  (GCM tag, unparsable) drops only that entry; a corrupt credential index drops the credentials
  (JS re-mirrors them) but keeps passkeys and pending saves; the Keystore key is deleted only
  when the key itself is proven unusable (e.g. `KeyPermanentlyInvalidatedException`). Never on
  a transient Keystore error (`UnrecoverableKeyException` alone is not proof), and never
  discard unsynced passkeys without that proof
- fill and sign-in activities finish when recreated (process death) and re-check the enabled
  flag; device auth is never carried over to a recreated activity
- a client-supplied `clientDataHash` is honoured only from a privileged browser on the
  allowlist; for apps the provider builds clientDataJSON itself

Keep these properties when changing autofill code. Still no network access anywhere.

Chrome 135+ only forwards forms to Android autofill services when the user turns on Chrome →
Settings → Autofill services → "Autofill using another service". The module reads that state
from Chrome's `AutofillThirdPartyModeContentProvider` (`autofill.browsers`) and deep-links to
it; Settings shows it as a setup step. "Use a different autofill service" opens Android's
picker (Android 14+: Passwords, passkeys & autofill) so users can go back to Google.

Suggestions carry the app's launcher icon (`VaultBrandIcon.kt`, by resource id): dropdown rows,
keyboard chips (`BlendMode.DST` so the keyboard's tint doesn't blank it) and sign-in sheet
entries, so users can see where a suggestion comes from. The Quick Settings tile keeps its
monochrome lock.

The save prompt ("Save to Secret Vault?") is one tap, with no app switch: on "Save" the service
writes the login into the native store at once (`AutofillStore.saveCaptured`: same site/app +
username replaces that login's password, otherwise a new `secret_<uuid>` login), shows a Toast
("Password saved/updated…") and queues an encrypted *pending save* carrying that `targetId`. JS
(`refreshPendingSaves`, on load and foreground while autofill is on, single-flight, only with a
loaded index, also while locked) copies each into the vault without a prompt (the system tap
is the confirmation): updates the login with that id (or the JS match: same username + site),
old password to history, or creates the login under `targetId`; then re-mirrors, removes a
native orphan, marks the backup dirty, discards the pending save and shows one status toast. A
copy that fails stays pending for `PendingSaveSheet`; dismissing it there (or saving it to
another entry) reconciles the native copy with the vault. Exception, kept on purpose: a
non-browser app reporting a web domain (embedded WebView, which could pose as bank.com) is NOT
saved natively; it becomes a pending save without `targetId` and opens the app for review, as
do Credential Manager "create password" requests.

A one-tap save creates the entry with `needsReview: true` (optional metadata, not in backups):
the list shows a "New" pill until the entry is opened or saved in the editor
(`markEntryReviewed`, no auth). Its label comes from `labelForCapture` (`src/vault/labels.ts`:
noise prefixes and public suffixes dropped, "accounts.google.com" -> "Google"). The single-save
toast carries `StatusMessage.entryId` and offers "View" (through `navigationRef`; the lock
overlay still applies). A one-tap create gets a label unique against existing entries
(`uniqueCaptureLabel`: "GitHub", "GitHub (user)", "GitHub 2"), since the editor refuses duplicate
labels; an unchanged password is discarded without a write or toast.

A one-tap save from an app stores the app's current signer hashes as the login's `appCerts`
(natively and on the pending save, which JS copies or unions into the entry), so its package
stays classified as an app. Without readable certs, without a site or package, or when the
matched login's stored certs reject the app, the capture goes to review instead. The pending
save is written FIRST (`saveCapturedWithPending`), then the native credential; a failed native
write turns it into a review save (no `targetId`), and if nothing could be stored the toast says
so, so a native-only credential never exists. One-tap saves add app certs only for a package
with none stored (no second signer without auth); review saves carry readable certs too. The save work runs off the main thread, the enabled flag is checked inside the store
lock, and a pending save with a `targetId` is never evicted: one-tap saves may exceed the soft cap
(20, which evicts review-only captures first) up to a hard cap of 100. JS reads pending saves
metadata-only and strictly (`listPendingSaves` rejects on a read failure) and one password at a
time (`getPendingSavePassword`). Turning Autofill off (and the launch-time wipe, re-run once
they're resolved) first settles pending saves (`settlePendingSaves`); an unreadable list never
wipes. If any remain, Settings asks: Review (re-shows `PendingSaveSheet`) / Turn off anyway
(explicitly discards them) / Cancel, like the passkey sync-before-wipe rule. `PendingSaveSheet` holds back on the editor, Backup,
Import, TotpScan and Onboarding routes.

"Never save for this site": the save prompt has a "Never" button
(`SaveInfo.setNegativeAction`, Android 11+ only: the NEVER style is API 30) that sends only the frame domain or app package (never
credentials) to the non-exported `NeverSaveReceiver`, which adds it to an encrypted exclusion
list in `AutofillStore` (`save_exclusions`, same key; `web:<host>` also covers subdomains,
`app:<pkg>` is exact; capped at 500; only recorded while autofill is enabled). Excluded sites get
no SaveInfo, `onSaveRequest` ignores them and the Credential Manager create-password path skips
them; filling is unaffected. The list is erased with the store when autofill is turned off; a
corrupt list drops only itself. Settings → Autofill → "Never save for" lists them for removal
(`getSaveExclusions` / `removeSaveExclusion`).

### iOS autofill (opt-in build flag)

With `IOS_AUTOFILL=1`, login entries are mirrored into a keychain access group shared with
the Credential Provider extension (`WhenUnlockedThisDeviceOnly`), and identities are
registered with `ASCredentialIdentityStore`. Every fill requires device auth. Off by default
until the extension's provisioning profile exists.

- the shared group is per variant (`$(AppIdentifierPrefix)<bundle id>.shared`, so the dev
  variant uses `….dev.shared`) and is NOT the app's default group, which stays first so
  `expo-secure-store` items are out of the extension's reach (`sharedKeychainGroup()` in
  `plugins/withIosAutofill.js`)
- each login is two keychain items (metadata; password + TOTP): the extension lists from
  metadata only and reads the password after device auth
- picking a login not saved for the site from "All logins" asks "Fill anyway?" first
- while the app's Autofill switch is off (`setOptions({ enabled: false })`) the extension
  offers and fills nothing and QuickType suggestions are removed
- same classification rule as Android: app ids never match web domains

### Passkeys (Android 14+): an explicit change to the model

Secret Vault is a Credential Manager provider (`docs/PASSKEYS.md`): passkeys (ES256) and saved
passwords appear in Android's sign-in sheet. Governed by the same Autofill switch; every use
requires device auth. No network, no Digital Asset Links fetch.

- Passkeys are vault entries of kind `passkey` (`src/vault/passkeys.ts`). The PKCS#8 private key
  is the secret value (`secret.<id>`); rp, user, credential id, user handle and the binding
  (browser `origin`, or `appPackage` + `appCertSha256`) are non-secret metadata `fields`
- Binding: an app-created passkey works only in that package with that signing cert; a
  browser-created one only in privileged browsers on the bundled allowlist
- **Threat-model change: the keys are software keys, exportable on purpose.** They are copied
  from the native store into `expo-secure-store` and into manual and automatic encrypted
  backups, so a passkey is as exposed as a password. It is never shown, copied, put in
  history or included in password health; `revealSecret` and friends refuse passkey entries
- Passkeys can't be created in the editor; edits are limited to label, folder, tags, notes, pin
- **Sync-before-wipe rule.** Native -> vault (`getUnsyncedPasskeys` -> one `saveSecretEntries`
  batch -> `markPasskeysSynced`, deduped by credential id) runs on load, foreground and unlock
  while autofill is on. It MUST run (and succeed) before any `clearAutofillCredentials()`,
  because clear() wipes native passkeys. If it fails, autofill stays on and the user is told.
  Vault -> native (`upsertNativePasskeys`) runs when autofill is turned on, after backup
  restore and on undo-delete; `removeNativePasskey` on delete
  Deleting a passkey first stores a non-secret tombstone (native id + credential id, AsyncStorage
  `local-secret-vault.passkeyTombstones`, capped) so a failed native removal can't be undone by
  the next sync: the sync skips and confirms tombstoned passkeys and retries their removal;
  undo-delete clears the tombstone. `deleteSecretEntry` updates the index before deleting values
  (a crash leaves orphan keys, never a listed entry without its value); a passkey without its key
  is left out of backups

### Card autofill (Android): an explicit, opt-in change to the model

- Settings → Autofill → Fill payment cards (`autofillCards`, default off; needs autofill on, always
  authenticates). Number, expiry, name and security code are copied to the native store; never the
  PIN, custom fields or notes. Turning it, or autofill, off wipes the copies
- The card index (label, last four digits, name, expiry) and the per-card secrets are separate
  encrypted blobs in the autofill store; listing cards never decrypts a number
- `src/vault/provider/cardMirror.ts` serialises every native card write and reconciles the store
  with the vault by revision (create, edit, trash, restore, undo, import, backup restore). Don't add
  another card write path
- A card form needs a card-number field or two `cc-*` / autofill-hint fields; names are only guessed
  inside one, never for gift, loyalty or ID cards. A card's security code is never treated as a
  login password or 2FA field
- Cards aren't tied to a site, so the prompt always names the requester (and the page around a
  payment frame). Only the number's frame or the page itself is filled; plain http asks first. No
  save prompt for cards. Not on iOS

### Expiry reminders: opt-in, local, value-free

- Settings → Reminders (`expiryReminders`, default off). `src/vault/reminderPlan.ts` (pure) turns
  entries into times: cards 30 days before, ID documents 180 and 30 days before, API keys at one year
- `Reminders.kt` sets inexact alarms and posts one fixed text that names nothing. Only the times are
  stored natively (`secret_vault_reminders`). iOS uses local notifications (not compiled yet)
- Tapping it only opens the app. Once unlocked, a dismissible banner on the vault list says what is
  due (`useDueReminders`, `dueEntries`). Don't add a deep link to Password health or any screen that
  shows entries: any app or website can open `secretvault://` links
- Not `expo-notifications`: it pulls in Firebase. Permissions: `POST_NOTIFICATIONS`,
  `RECEIVE_BOOT_COMPLETED`; don't add exact alarms

### Attached files

- Any entry except passkeys. Limits in `src/vault/attachmentLimits.ts`: 5 MB a file, 20 MB for all
  files, 20 per entry
- Each file has its own random AES-256-GCM key, with the attachment id as AAD
  (`src/backup/attachmentCrypto.ts`). Ciphertext: `documentDirectory/.attachments/<id>`. Metadata:
  `SecretSummary.attachments`. Keys: `attkeys.<entryId>` in `expo-secure-store`
- Write order is ciphertext, key, metadata; delete in reverse. A save of a stored entry keeps
  its stored list (the caller's may be stale); only `patchAttachments`, or a restore or merge with
  `replaceAttachments`, changes it. Orphans are swept after a day, and never once
  an index repair snapshot exists
- Decrypted copies live in `cache/opened-attachments/`, cleared on lock and at launch. Opening in
  another app hands it a copy, and the UI says so first
- Backups carry the sealed bytes in an optional top-level `attachments` field and the keys inside the
  encrypted payload (additive, no version bump). A backup that would miss a file is not made; a
  restore checks each file and reports the ones it couldn't bring back

### Recovery codes

One secret field on logins, `recoveryCodes`: one code per line, used ones prefixed `[x] `
(`src/vault/recoveryCodes.ts`). Shown behind auth like any secret field.

### Encrypted backup: an explicit change to the model

Backup & restore writes ONE file containing every secret (values, template fields, 2FA
secrets, password history), encrypted with a user-chosen password:

- PBKDF2-HMAC-SHA256 (v1, the default: 600,000 iterations, random 16-byte salt) or Argon2id
  (v2, opt-in: `t=3, m=65536, p=1`, random 16-byte salt), then AES-256-GCM via `expo-crypto`
  with versioned AAD (`secret-vault-backup:v1` / `:v2`); format is self-describing JSON
  (`src/backup/`), and restore/verify open both
- both KDFs run natively first where available (`deriveKeyPbkdf2Native` on Android and iOS,
  `deriveKeyArgon2idNative` on Android only, Bouncy Castle) and fall back to `@noble/hashes`
  with identical output. Pure-JS Argon2id takes minutes on Hermes, so `BackupScreen` offers
  "Stronger (Argon2id)" only when `hasNativeArgon2id()`: iOS restores v2 files (slowly, in JS)
  but doesn't create them. The `Sodium` pod (libsodium) was tried for iOS and removed: its
  prebuilt library didn't link in the CI build
- `decryptBackup` hands iv, ciphertext and tag to expo-crypto's `AESSealedData.fromParts` as
  bytes: the native side (Android `Either<ByteArray, Int>`, iOS `Either<Data, Int>`) rejects a
  base64-string tag despite the typings, which once made every restore fail as "wrong
  password". The Jest mock (`__tests__/support/expoCryptoMock.js`) enforces the same rule.
  Plaintext is decoded with `utf8Decode` (`src/utils/utf8.ts`), not a bare `TextDecoder`
- `ciphertext()` is asked for bytes, which the app encodes itself: expo-crypto documents an
  `encoding` option that its native code calls `outputFormat` and ignores (58.0.9, Android and
  iOS). Until Dec 2026 every backup was therefore written with `data` as `{"0":12,"1":255,…}`,
  which no version could restore. `readLegacyData` (app and extension) still opens those files:
  keep it. The Jest mock ignores `encoding` like the native code
- every new backup is opened again before it is handed out (`serializeChecked`); don't skip that
- restore derives the index flags (`hasTotp`, `secretFieldKeys`, `historyCount`, `codeOnly`)
  from the restored values; `needsReview` is never written to or read from a backup
- export requires device auth whenever the device has a screen lock (without one there is
  nothing to prompt with); minimum backup password length is 10
- export reads every value strictly and creates no file if any entry can't be read
- the app never uploads it; the user stores or shares the file. A forgotten backup password
  cannot be recovered
- Android saves it with the system save dialog (`saveCopy`, `SaveCopy.kt`: ACTION_CREATE_DOCUMENT,
  no storage permission), reads the copy back and compares it, and reports it saved only when it
  matches. iOS uses the share sheet, which has Save to Files
- a shared file stays in `cache/exports/<time>/` for 10 minutes (`clearOldExports`, also at launch
  and before the next export). Android's share sheet closes as soon as an app is picked, often
  before that app has read the file: deleting it then gives that app an empty or cut-off backup
- opening a file tells `empty-file`, `incomplete-file` and `cannot-open` (failed before the password
  was tried) from `wrong-password`: never blame the password for the others. A damaged entry is
  left out and counted (`damagedEntries`); it doesn't make the whole file unrestorable
- this is the second high-value artifact the old "deferred import/export" note warned about,
  so keep the warning UX in `BackupScreen` and never add cloud backups casually (automatic
  local-folder backups exist, see below)

### Automatic backups: an explicit, user-requested change to the model

Settings `autoBackupEnabled` (default false for existing users; onboarding turns it on for new
installs, `AUTO_BACKUP_ENABLED_FOR_NEW_USERS`). Backups are written to a folder the user picks:

- **Trade-off, called out in the UI**: unlike manual export, an automatic backup reads EVERY
  secret WITHOUT a device-auth prompt, and a key derived from the backup password is stored on
  the device (`expo-secure-store`, key `local-secret-vault.autoBackupKey`; JSON of
  `{key, salt, iterations}`). The password itself is never stored. Setting/changing the
  password does require device auth (when a screen lock exists). Backup files can't be read
  without the password, but the stored key lets the app (or anything with app-level access to
  the device) write backups, and lets someone who gets at the key decrypt them.
- Format: byte-compatible v1 files. The KDF runs ONCE at setup (PBKDF2-SHA256, 600k, random
  16-byte salt); every backup re-uses that key + salt with a fresh random IV and the same
  AES-256-GCM/AAD (`encryptBackupWithKey` in `src/backup/backupCrypto.ts`). Restore uses the
  normal flow with the backup password. Changing the password creates a new salt/key; older
  files keep their old password.
- Content: identical to manual export, strict reads (`src/vault/backupRead.ts`); if any entry
  can't be read NO file is written and an error status is recorded. An empty vault writes nothing.
- Folder: Android uses the Storage Access Framework (`expo-file-system/legacy`
  `StorageAccessFramework`); the grant is persisted by the library
  (`takePersistableUriPermission`). If it is lost, the status error asks to choose the folder
  again. iOS uses a security-scoped folder picker (`UIDocumentPickerViewController`, native
  module): the folder's bookmark is kept in UserDefaults and the stored folder is
  `ios-bookmark://auto-backup`; reads, writes and deletes go through the native module. Without
  the native picker (older build), files go to the app's `Documents/Backups`
  (`UIFileSharingEnabled` + `LSSupportsOpeningDocumentsInPlace` in app.json make it visible in
  Files; this exposes the whole app Documents folder, so never store other data there). That
  path is resolved at write/list time (`iosBackupFolder()`), never taken from the stored
  folder, since the app container path changes across updates. The user may pick a
  cloud-synced folder; the app itself never touches the network.
- Names `SecretVault-auto-YYYY-MM-DD-HHmm.svbackup` (local time); the newest 5 and one older (up to a month)
  are kept, only
  files matching that name (or written by the app and tracked) are ever deleted.
- Scheduling (`src/vault/autoBackupController.ts`): any data change (save, delete, undo,
  restore/import, pending-save apply; deletes count immediately, not after the undo window;
  NOT pins or last viewed/copied) marks the vault dirty and starts a 45 s debounce; going to
  the background backs up at once when dirty; on open/unlock a dirty vault backs up at once if
  the last success is over 24 h old. Never while the vault is locked, never two at once. A
  failure keeps the vault dirty, with no retry loop.
- Status (no secrets) lives in AsyncStorage `local-secret-vault.autoBackupStatus`
  (`src/storage/autoBackupStorage.ts`) and in `VaultState.autoBackup`. Turning off deletes the key.
- Keep the warning UX in `AutoBackupSection` and don't make this cloud-aware.
- "Check backup password" (`src/backup/verify.ts`) re-derives with the stored salt/iterations and
  compares to the stored key in constant time: no device auth (it reveals nothing), the typed
  password is never stored and is cleared after each check and on lock.
- "Check file without restoring" (Backup → Restore) decrypts a picked file in memory and
  reports its entry count and date; nothing is imported, the picker's cache copy is deleted.
- Reminders (`src/vault/backupReminder.ts`, `useBackupReminder`): ~90 days after the backup
  password was set or last checked, a dismissible card (Backup screen) and banner (vault list)
  ask "Do you still remember your backup password?"; "Remind me later" snoozes 14 days. Only
  timestamps are stored (uiPrefs `backupPasswordCheckedAt`, `backupReminderSnoozedUntil`). The
  vault list shows "Backups are behind" when the vault is dirty and the last success is 7+ days old.

### Wi-Fi sharing and joining

- "Share network" shows the standard `WIFI:` QR. "Share as image" encodes it as a PNG in JS
  (`src/utils/qrPng.ts`, no view-snapshot module) and opens the share sheet (Quick Share,
  AirDrop, messages). The image contains the password; the UI says so. The temp file lives
  in `cache/wifi-share/` and is cleared ~10 min after sharing, on lock, before each new share
  and on launch (not immediately: Android returns from the chooser before the receiver has
  read the file)
- "Join on this phone" (`joinWifiNetwork`) reveals the password (reveal-auth per settings)
  and hands it to the OS: Android 11+ `Settings.ACTION_WIFI_ADD_NETWORKS` (the system's
  "Save this network?" dialog; no Wi-Fi/location permissions; no WEP), iOS
  `NEHotspotConfiguration` only in builds with `IOS_WIFI_JOIN=1` (Hotspot Configuration
  entitlement). The OS then owns that copy of the password
- Sending Wi-Fi credentials *to another phone* as a system "join network" offer (Android's
  Quick Share Wi-Fi, iOS's password sharing) is not available to apps; the QR image is the
  closest equivalent

### Changes from Chrome: an explicit, user-requested change to the model

The companion extension (`extension/`) opens backups read-only and records
logins added or edited in the browser in an encrypted change log. It writes the log to
`SecretVault-changes-<browser id>.svchanges` in the backup folder (synced by a tool the user
chose, e.g. Syncthing over Wi-Fi; the app still has no network) or as a file the user moves.

- Envelope: the backup envelope (`backupCrypto.ts`) with format `secret-vault-changes` and AAD
  `secret-vault-changes:v1`/`:v2`, made with the KDF section of the backup the extension loaded.
  So the app opens it with the stored automatic-backup key when salt and iterations match
  (`decryptWithKeyMaterial`, no prompt: it only reads), else asks for the backup password. A
  changes file can't pass for a backup or the other way round (format check + AAD)
- Payload (`src/backup/changesData.ts`, parsed strictly, max 500): ordered `create` (login
  fields, `entryId` chosen by the extension) and `update` (partial fields + `baseUpdatedAt`).
  Logins only; no deletes. Port of the extension's `src/shared/changes.ts`: keep in step
- Found by `useBrowserChanges` on unlock and foreground (Android SAF folder, iOS app
  `Documents/Backups`; not an iOS bookmarked folder: there the user picks the file on the
  Backup screen, "Apply changes from Chrome"). The decrypted file stays in a ref, dropped on
  lock; screens get a value-free plan (`VaultState.browserChanges`). A vault-list banner opens
  `BrowserChangesScreen`
- Conflicts: applying sets `updatedAt = change.at`, so later browser edits chain; a login
  changed on the phone since is a conflict, applied only if the user ticks it. Missing,
  trashed, non-login and already-existing targets are skipped
- Applying always needs `ensureStrongAccess`. Updates read strictly; the old password goes to
  history. Creates get `needsReview` and a unique label ("X (Chrome)"). Autofill is re-mirrored
  and the backup marked dirty. If one change fails, later changes to the same login are held
  back, applied ids are recorded and the file is kept for a retry
- Handled ids (applied or declined), never values, go to AsyncStorage
  `local-secret-vault.handledChanges` (180 days, max 2000) and into every backup as the
  optional `handledChanges` field. The extension drops them from its log when it loads that
  backup. A file whose changes are all handled is deleted silently; the processed file is
  deleted after apply/discard
- `__tests__/browserChanges.test.ts` opens a fixture written by the extension's own code
  (regenerate with the extension's `scripts/generate-changes-fixture.ext-test.ts`)

### Import from other apps: plaintext files, read once

`ImportScreen` (Settings → Data → "Import from another app", route `Import`) reads an
UNENCRYPTED export from Chrome/Google, Apple Passwords, Bitwarden (JSON/CSV), 1Password,
LastPass, KeePass(XC), Proton Pass or a generic CSV (`src/import/`, pure parsers; CSV separator
comma, semicolon or tab, detected from the header).

- the file is read once through the document picker's cache copy; the parsed data (plaintext
  passwords) is held only in a `VaultProvider` ref, never in screen state or storage, and is
  dropped on commit, cancel, screen blur/unmount and lock; the cache copy is deleted then
- `commitImport` requires device auth (`ensureStrongAccess`), saves with one
  `saveSecretEntries` batch and mirrors logins to autofill like the backup import
- encrypted Bitwarden exports are refused with a message; identities and unsupported types are
  skipped and counted; hidden custom fields are not imported (notes are metadata, not secret storage)
- the done screen warns the user to delete the original file from the phone, Downloads and Drive
- never add network access, and don't keep the parsed file or its text around longer than needed

### Diagnostic report: local only, shared by the user

No crash reporting SDK (Sentry etc.): it needs network. Crash insight comes from Play Console /
Xcode Organizer (OS-collected) plus a local log (`src/diagnostics/`):

- records fatal and non-fatal JS errors (global handler; a fatal one is stored, up to 800 ms,
  then handed to React Native so the crash still happens and reaches Play), unhandled promise
  rejections (release, Hermes tracker) and `console.error` / `console.warn`
- everything passes `scrubText` / `scrubStack` first: quoted text, URLs (incl. otpauth and
  content://), emails, domains, long tokens and 6+ digit numbers are replaced; stacks keep
  only function names and `file:line:col`; route names only, never params. Never log entry
  data deliberately; the scrubber is a safety net, not a licence
- AsyncStorage `diagnostics.events`, newest 30, repeats counted; nothing leaves the device
  except when the user taps Settings → About → "Share diagnostic report" (share sheet, plain
  text, with app version/build/id, OS and phone model), which can also clear it

### Other secret storage keys

Per entry, in `expo-secure-store`: `secret.<id>` (primary value), `fields.<id>` (secret
template fields), `totp.<id>` (otpauth URI), `history.<id>` (up to 10 previous values),
`attkeys.<id>` (keys of its attached files). `gate*` keys: see `docs/VAULT_PASSWORD.md`.
Metadata only flags their existence (`secretFieldKeys`, `hasTotp`, `historyCount`).
A code-only login (`codeOnly`, only with `hasTotp`) stores no primary value.
Index copies, also in `expo-secure-store`: `local-secret-vault.index.previous` (last-known-good
index, written after a successful primary write when the entry-id set changed, when the copy is
over 10 minutes old, or on the first write after launch; not for pins/stamps),
`local-secret-vault.index.previous.saved` (the good copy kept when recovery empties the index),
`local-secret-vault.index.corrupt` and `.index.corrupt.older` (damaged indexes kept aside by
recovery, never deleted).

### Index recovery

When the metadata index is readable but malformed, or missing while `index.previous` still holds
entries (state `missing`), `IndexRecoveryCard` (vault list) offers a
guided repair (`recoverVaultIndex`): use the last good copy, empty the index and restore a backup
file, or start empty. Every option needs device auth and first moves the damaged index aside
(above); secret values are never touched, so entries saved after the last good copy are
orphaned (values kept, not listed). A Keystore read failure (index unreadable) offers only
Retry. The native autofill mirror is not rewritten by recovery (it may be the last copy of
those logins).

Orphans can be re-listed: `scanOrphanedSecrets` (Backup screen focus, after a repair) finds ids
in the snapshots kept aside whose values still exist. It runs without device auth, so it only
looks when a repair snapshot exists (`index.corrupt`, `.corrupt.older`, `index.previous.saved`;
never just because of the routine `index.previous`) and checks existence only: expo-secure-store
has no "exists" call, so each item is read and immediately dropped, never parsed or kept.
`recoverOrphanedSecrets` requires `ensureStrongAccess` and re-attaches them under unique labels
without touching their values.

### Password checks

- Common passwords (`src/vault/commonPasswords.ts`): offline, lazy-loaded Golomb-coded set of
  the SecLists xato-net top 100k (MIT), generated by `scripts/generate-common-passwords.js`;
  lowercase match, false-positive rate ~1e-6; a block index (checkpoint every 64 values) lets a
  lookup decode one block instead of the whole set. Used by the strength meter (score 0) and the health
  "Common" category. It is not a live breach check and nothing leaves the device.
- Passphrases (`src/vault/passphrase.ts`): EFF large wordlist (CC BY 3.0 US, © Electronic
  Frontier Foundation), lazy-loaded from `src/vault/data/effWordlist.ts`
  (`scripts/generate-eff-wordlist.js`), unbiased selection from `expo-crypto` random bytes.
- Duplicates (`src/vault/duplicates.ts`, `DuplicatesScreen`, linked from Password health):
  logins with the same username and an overlapping site (app ids only match identical app ids),
  or no sites and the same label ignoring "(imported)"; never passkeys. `mergeEntries` always asks
  for device auth, reads every value strictly, saves the kept entry before deleting the others,
  moves the others' passwords into its history (overflow beyond 10 is reported) and has no undo.

- Password health (`src/vault/health.ts`): age is informational and doesn't lower the score (NIST
  SP 800-63B). Dismissed warnings live on the entry (`healthIgnored`, metadata) and are applied by
  `applyDismissed`; any code that changes a primary secret must clear them. ID documents warn 180
  days ahead, cards 60.

### Google Authenticator import

- `src/vault/totpMigration.ts` decodes `otpauth-migration://` QR codes with a strict hand-written
  protobuf reader: null for anything malformed; counter-based (HOTP), MD5 and too-short accounts
  are reported, not silently dropped
- Scanned accounts are secrets: they live only in `src/vault/totpImportSession.ts` (memory), never
  in route params, and are dropped on lock, on leaving the flow and after saving
- `src/vault/totpImportPlan.ts` suggests a login only when the match is unambiguous and never
  replaces an existing code by default. `useTotpImport` always asks for auth, reads passwords
  strictly and reports partial saves

### Moving to a new phone, and the emergency sheet

- Moving is an ordinary encrypted backup whose password is six random words
  (`src/vault/transferCode.ts`, about 77 bits), shown on the old phone and held only in screen
  state. The file stays in the cache until the screen closes, because Quick Share may read it only
  after the other phone accepts
- The emergency sheet (`src/vault/emergencySheet.ts`, `expo-print`) is one escaped, self-contained
  HTML page. It must never contain a secret: passwords are written on it by hand

### 2FA codes view

`revealAllTotp` reads every entry's otpauth URI after ONE prompt (per "require auth on
reveal"). Exception: it doesn't prompt within 15 s of a device-auth unlock
(`CODES_AFTER_UNLOCK_MS`, reset on lock), so opening the app on the Codes view isn't two prompts
in a row; every other reveal still asks. The parameters live only in `CodesList` state and are
dropped on lock. `copyTotpValue` copies a code from those parameters without a second prompt
(only for entries with `hasTotp`). Revealing all codes doesn't stamp "last viewed".
Also in `expo-secure-store`: `local-secret-vault.autoBackupKey` (derived backup key, see Automatic backups).

## Important limitations

- Expo Go does not fully represent production-native behavior for:
  - auth-on-reveal
  - screenshot blocking
- iOS real-device native install requires Apple Developer Program membership for EAS distribution
- Verified apps are Android-only. Passkeys: Android 14+ (Credential Manager); on iOS 17+ the
  AutoFill extension is also a passkey provider (`ProvidesPasskeys`, synced with the vault like
  Android), only with `IOS_AUTOFILL=1`, and UNVERIFIED: the extension's Swift has never been
  compiled (the module's Swift, incl. the folder picker and passkey bridge, compiles in CI)
- Passkey interop with real sites and browsers is unverified until tested on a device (see
  `docs/PASSKEYS.md`)

## Coding constraints for future agents

- Do not add a backend or sync flow unless explicitly requested
- Do not change the backup format or KDF parameters without versioning (`version` field)
- The browser extension in `extension/` (its own npm project; Chrome, and Firefox 149+ with
  `npm run build:firefox`) reads backup files with
  ports of `src/backup/backupCrypto.ts`, `backupData.ts`, `isAppPackage`, `totp.ts`, the
  strength meter, health checks, generators and bundled data, and writes changes files that
  `src/backup/changesData.ts` parses: keep them in step when changing the format, payload,
  matching lists, TOTP parsing or the changes format (bump its `version`)
- Do not weaken the local-only security model without calling it out explicitly
- Prefer platform or Expo-supported security APIs over random third-party crypto packages
- Release Android builds have no `INTERNET` permission (`withReleaseNoNetwork`), so "no
  network" is enforced by the OS. Legacy storage permissions and `READ_MEDIA_IMAGES` are blocked
  via `android.blockedPermissions` in `app.config.js` (backups use SAF, sharing a FileProvider).
  Don't add network or storage permissions back
- Keep list metadata separate from secret values
- Preserve backward compatibility for stored metadata when adding new fields

## Current product features

- create secret
- edit secret
- reveal secret
- copy secret
- auto-clear clipboard
- delete with confirm + undo
- pin/unpin (metadata only, no auth)
- login fields: username and websites/apps
- password generator (random or EFF passphrase) and strength meter with an offline
  common-password check
- Android autofill service (opt-in): fill, save prompt, keyboard suggestions, 2FA fill, payment
  cards (own switch)
- opt-in reminders before cards, ID documents and API keys are due
- iOS AutoFill extension (build flag, unverified until a signed CI build)
- entry templates: login, card, Wi-Fi (QR, share QR image, join on this phone), API key, SSH key,
  bank account, ID document, secure note
- attached files (encrypted, in backups), recovery codes with used marks
- 2FA (TOTP) codes with QR scanning; a "2FA codes" view (top-left switch on the vault list) and
  code-only logins (2FA key, no password)
- password history (last 10 values)
- password health check (common, weak, reused; old for information), dismissible warnings, and
  duplicate merge
- optional vault password with biometrics bound to the enrolled fingerprints and faces
- Google Authenticator import (multi-code exports)
- guided move to a new phone, printable emergency sheet
- last viewed / copied / autofilled
- encrypted backup & restore, backup file check without restoring
- automatic encrypted backups to a chosen folder (rotating, debounced; Backup screen), backup
  password check and reminders, stale-backup warning
- one-tap autofill save (no app switch), "Never save for this site", "New" marker on auto-saved logins
- guided recovery of a damaged vault index
- import from other password managers (Chrome/Google, Apple, Bitwarden, 1Password, LastPass, KeePass, Proton Pass, generic CSV)
- apply logins added or edited in the Chrome extension (changes file via the backup folder,
  reviewed, conflicts flagged, device auth)
- Quick Settings tile and launcher shortcuts (Android)
- passkeys in Android's sign-in sheet (Android 14+, opt-in with Autofill), synced into the vault and backups
- tags
- collections/folders
- search (multi-word, typo-tolerant, ranked)
- sorting
- settings
- light and dark themes (System / Light / Dark), wallpaper colours on Android 12+
- local diagnostic report (Settings → About), Play Console native debug symbols
- lock overlay

## Near-term priorities

- validate real native builds and everything marked unverified in `docs/ROADMAP.md`
- verify screenshot blocking and auth-on-reveal outside Expo Go
- polish branding and release flow

## Useful commands

Node 24 (`.nvmrc`; Expo SDK 58 needs 22.13+, 24.3+ or 26+).

```bash
source ~/.nvm/nvm.sh
nvm use
npx tsc --noEmit
npx jest
npm start
# Android native unit tests (module), from android/ after a prebuild:
./gradlew :vault-autofill:testDebugUnitTest
```

## Build notes

- Android builds are local: `npm run build:android:dev:arm64` (see `docs/RELEASE.md`)
- `package-lock.json` is committed; CI uses `npm ci --legacy-peer-deps` until
  `@bacons/apple-targets` supports SDK 58
- import icons per family (`import Ionicons from '@expo/vector-icons/Ionicons'`), never from the
  `@expo/vector-icons` barrel, which bundles every icon font
- `android/` and `ios/` are generated by `expo prebuild --clean`; never keep hand edits or
  keystores in them. Put native changes in config plugins or `modules/`
- The `dev` variant (`APP_VARIANT=dev`, `com.gravityinfinite.secretvault.dev`) installs
  alongside the Play build for USB testing
- iOS "Join on this phone" for Wi-Fi: build with `IOS_WIFI_JOIN=1` once the App ID has the
  Hotspot Configuration capability (otherwise the button is hidden)
- iOS builds run on GitHub Actions (`.github/workflows/build-ios.yml`); `eas.json` is optional. The
  workflow's run number is the iOS build number, shown in Settings → About: check it against the run
  before debugging a report, since every build has the same version
- Don't combine `headerLargeTitle` with `headerTransparent: false` in the stack: before iOS 26 the
  screen's buttons are then measured a header's height too high, and any tap that moves is dropped
- Never open a system sheet (share sheet, picker) over a React Native `Modal` on iOS: if the modal
  closes first, an invisible window stays and blocks the app. Close it, wait 350 ms, then open
- `.github/workflows/test.yml` runs the type check, Jest in three shards and the extension's
  `npm run check` (Chrome and Firefox builds) on every push and pull request
- iOS autofill: run the iOS workflow with `ios_autofill: true` once the extension App ID,
  AutoFill capability and its provisioning profile exist (see the workflow inputs/secrets)

## If resuming work in a future session

Read these files first:

1. `README.md`
2. `AGENTS.md`
3. `docs/ARCHITECTURE.md`
4. `docs/DESIGN.md`
5. `docs/ROADMAP.md`
6. `docs/RELEASE.md`
