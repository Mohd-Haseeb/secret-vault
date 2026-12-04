# Passkeys and the Android sign-in sheet

Status: native Android half implemented, not device-tested. The JS half is wired (see AGENTS.md,
src/vault/passkeys.ts, VaultProvider); the remaining open items are listed under "JS integration".

Secret Vault is an Android 14+ (API 34) **Credential Manager provider** for:

1. **Passkeys** (WebAuthn, ES256) created and used by native apps and by privileged browsers.
2. **Saved passwords** in the system sign-in sheet (the Credential Manager counterpart of autofill).

iOS is out of scope for now. Everything is offline: no Digital Asset Links fetch, no network.
The same in-app **Autofill** switch governs this provider (`AutofillStore.isEnabled()`): while
off, the provider offers and creates nothing.

## Code map (`modules/vault-autofill/android`)

| File | Role |
| --- | --- |
| `PasskeyCore.kt` | Pure Kotlin (JVM-testable): base64url, CBOR, authenticatorData, COSE key, attestation object, clientDataJSON, ECDSA, request parsing, rpId/origin/binding policy, allowlist filter |
| `CredentialCallers.kt` | Resolves the caller: package, signing-cert hash, or a verified browser origin |
| `VaultCredentialProviderService.kt` | `CredentialProviderService`: begin-get / begin-create, offers entries only |
| `CredentialProviderActivity.kt` | Translucent auth activity: BiometricPrompt then builds the response |
| `AutofillStore.kt` | Encrypted passkey list + per-passkey private-key blobs |
| `VaultAutofillModule.kt`, `../index.ts` | JS API |
| `res/raw/privileged_browsers.json` | Bundled privileged-browser allowlist |
| `res/xml/vault_credential_provider.xml`, `res/values*/vault_credential_provider.xml` | Provider capabilities; `enabled` bool is false below API 34 |

Gradle adds `androidx.credentials:credentials:1.5.0` (provider API only; minSdk unchanged).

## Data model

Stored in the same SharedPreferences file and under the same non-exportable Keystore AES-256-GCM
key as the autofill store:

- `passkey_index`: encrypted JSON array of metadata. **Never contains private keys**, so matching
  never decrypts a key.
- `pk.<id>`: encrypted PKCS#8 bytes of the EC P-256 private key (one blob per passkey).

Metadata: `id` (uuid), `rpId`, `rpName`, `userName`, `userDisplayName`, `userHandle` (b64url),
`credentialId` (b64url, random 16 bytes), `createdAt`, `lastUsedAt`, binding (`appPackage` +
`appCertSha256`, or `origin`), and `synced` (false until the JS vault confirms it).

Keys are **software** EC P-256 (`KeyPairGenerator("EC")` with `secp256r1`), not AndroidKeyStore,
so they can be exported to the JS vault and end up in the encrypted backup file. Trade-off: the
private key exists in app memory briefly during signing, and a copy lives in the JS vault
(`expo-secure-store`) as well.

Corruption handling matches the existing store: only proof of corruption (bad GCM tag,
invalidated key, unparsable JSON) drops data, never a transient Keystore error. A corrupt passkey
index drops only passkey data (passwords have their own checks). `clear()` wipes passkeys too.

## Flows

All of get / create-passkey requires **device auth** (BiometricPrompt, `BIOMETRIC_STRONG |
DEVICE_CREDENTIAL`), regardless of the "require auth on reveal" setting. Devices without a screen
lock get nothing. The activity re-derives the caller and re-checks eligibility from the system's
request; it does not trust its own extras.

**Begin get** (`onBeginGetCredentialRequest`): returns nothing when autofill is off, the device is
insecure, or the caller can't be verified.
- `BeginGetPasswordOption`: logins matching the caller using `CredentialMatcher` rules: exact
  package name for apps; exact-or-subdomain of the verified origin's host for privileged browsers.
- `BeginGetPublicKeyCredentialOption`: parses `rpId` / `allowCredentials`; offers passkeys where
  `PasskeyPolicy.usable` holds (rpId equal, allowed id if the list is non-empty, binding check).
- `Action` ("Search Secret Vault…"): offered when `BeginGetPasswordOption` is present so the user can
  authenticate, search all saved password logins, and confirm filling a non-matching login (while still
  strictly refusing stored `appCerts` mismatches).

**Assertion**: authenticatorData = SHA-256(rpId) | flags | signCount(0). Signature = ECDSA-SHA256
(DER) over authData || clientDataHash. If the caller supplies `clientDataHash` (browsers), that is
signed and `clientDataJSON` in the response is empty (the browser builds its own). For apps the
clientDataJSON is `{"type":"webauthn.get","challenge":...,"origin":"android:apk-key-hash:<b64url
sha256 of signing cert>","crossOrigin":false,"androidPackageName":...}` and its SHA-256 is signed.
Response is AuthenticationResponseJSON (`authenticatorAttachment: "platform"`).

**Create passkey**: offered only when the request allows ES256 (alg -7; an empty/missing
`pubKeyCredParams` counts as allowed, per WebAuthn defaults) and the rpId is allowed for the
caller. In the activity: auth, refuse if `excludeCredentials` matches one of ours (`InvalidStateError`),
generate the key pair and a random 16-byte credential id, AAGUID = 16 zero bytes, attestation
`fmt: "none"` with empty `attStmt`, COSE_Key `{1:2, 3:-7, -1:1, -2:x, -3:y}`. The passkey is saved
(encrypted, `synced = false`) **before** the response is returned. Response is
RegistrationResponseJSON with `transports ["internal","hybrid"]`, `publicKey` (SPKI), `publicKeyAlgorithm -7`.

**Create password** (`CreatePasswordRequest`): no auth (nothing is released). It becomes a
**pending save** in `AutofillStore` (domain for a verified browser, package for an app), so the
app's existing "Save this login?" flow handles it. Skipped when the app's save offer setting is
off or the login already exists exactly. The user opens the app to review it.

## Security properties

- Private keys and passwords are released only after device auth, per use.
- **App binding.** A passkey created by native app X is usable only by a caller with the same
  package name and the same single signing-certificate SHA-256. There is no Digital Asset Links
  check (offline), so an app can create a passkey for any plausible rpId, but only it can ever
  use it; a real relying party will in practice reject its `android:apk-key-hash` origin unless the
  app's cert is on that RP's list. Consequences: an app-created passkey is **not** offered in a
  browser, a browser-created passkey is **not** offered to an app, and a re-signed or rotated-key
  app loses access (multi-signer apps are refused). Signing-cert history is not consulted.
- **Browser origin.** A browser's reported origin is trusted only if the OS marks it populated
  **and** `CallingAppInfo.getOrigin(allowlist)` accepts the caller (package + signing cert on the
  bundled list). Unlisted browsers get nothing for passwords and passkeys.
- **Allowlist.** `res/raw/privileged_browsers.json` is Google's list
  (`https://www.gstatic.com/gpm-passkeys-privileged-apps/apps.json`), **downloaded 2026-12-03**
  (29,657 bytes) as a development-time step; the app never fetches it. At runtime only
  `"build": "release"` signatures are used; `userdebug` entries (AOSP images/emulators) are
  dropped. Refresh by re-downloading and rebuilding; new browsers need a new app release.
- **rpId rules (web).** rpId must be canonical lower-case ASCII, have 2+ labels, not be an IP, not
  be a known public suffix, and equal the origin host or be a parent domain of it. Origin must be
  `https`. **Limitation:** the public-suffix check is a small built-in list (common `co.uk`-style
  suffixes and shared-hosting domains such as `github.io`, `vercel.app`), not the full Public
  Suffix List, so an uncommon public suffix not on the list is not rejected here.
- The password path allows `http` origins like autofill does; passkeys do not.
- Same "package name is trusted" caveat as autofill applies to password matching for apps.

## Choices and limitations

- **Attestation:** none (`fmt: "none"`, zero AAGUID). Relying parties that require attestation
  will refuse Secret Vault.
- **Sign counter:** always 0 (no counters; they would have to be synced between vault and
  native store). Relying parties must treat 0 as "not supported".
- **Flags:** UP and UV set on every assertion/registration (we always authenticate with
  biometric/device credential). **BE = 1** (backup eligible: the key is exportable into the
  vault backup). **BS = 0**: the app can't know a manual backup file exists, so it never claims
  "backed up". The BE/BS values must stay constant over a credential's life; both are the
  constants `FLAG_BE` / `FLAG_BS` in `PasskeyCore.kt`.
- Only ES256. No RS256, no extensions (`clientExtensionResults` is `{}`), no PRF/largeBlob.
- Re-registering for the same `(rpId, userHandle)` and same caller binding (`origin` or
  `appPackage + appCertSha256`) atomically supersedes the older passkey in the native store and
  deduplicates the replaced entry during vault sync.
- Android 14+ for Credential Manager; iOS 17+ passkeys implemented in `CredentialProviderViewController.swift`
  and `VaultAutofillModule.swift` (active when built with `IOS_AUTOFILL=1`).
- Passkeys were not exercised on a device by the implementer. Unverified: the system sheet UX,
  `isEnabledCredentialProviderService` (hidden API; reflection with a `Settings.Secure` fallback),
  how Chrome/Firefox treat an empty `clientDataJSON`, and entry icons.

## JS API (`modules/vault-autofill/index.ts`)

```ts
isCredentialProviderSupported(): boolean              // Android 14+
isCredentialProviderEnabled(): Promise<boolean>       // false if unknown
openCredentialProviderSettings(): Promise<boolean>
getUnsyncedPasskeys(): Promise<NativePasskey[]>       // natively created, incl. privateKey (PKCS#8 base64)
markPasskeysSynced(ids: string[]): Promise<boolean>   // call only after the vault stored them
upsertNativePasskeys(passkeys: NativePasskey[]): Promise<void>  // vault -> native (restore / re-enable)
removeNativePasskey(id: string): Promise<void>
consumeAutofillUsageEvents()                          // now also reports passkey ids (see below)
```

`NativePasskey = { id, rpId, rpName?, userName, userDisplayName?, userHandle, credentialId,
privateKey, createdAt, lastUsedAt?, appPackage?, appCertSha256?, origin? }`.

Usage: signing a passkey (or filling a password) calls `recordUsage(id)`, so
`consumeAutofillUsageEvents()` returns passkey ids too. The vault should look the id up among
its `passkey` entries (`passkeyId === event.id`) and update "last used". Native `lastUsedAt` is
also updated, and `upsertNativePasskeys` keeps the newer of native and JS values.

## JS integration

Done (src/vault/passkeys.ts, VaultProvider):

1. Entry kind `passkey`: the PKCS#8 private key is the secret value (stored, backed up, never
   shown); rp, user, credential id, user handle and the binding are metadata `fields`.
2. Native -> vault sync on load, foreground and unlock while autofill is on:
   `getUnsyncedPasskeys()` -> one `saveSecretEntries` batch -> `markPasskeysSynced(ids)`,
   deduped by credential id.
3. Vault -> native: `upsertNativePasskeys(...)` when autofill is turned on, after backup restore
   and on undo-delete; `removeNativePasskey(id)` on delete.
4. Sync-before-wipe: turning autofill off syncs first and keeps autofill on (telling the user)
   if the sync fails, because `clearAutofillCredentials()` also wipes native passkeys.
5. Re-enable pushes every `passkey` entry back to the native store.

Open:

6. Settings shows the provider setup step (`isCredentialProviderSupported()`,
   `isCredentialProviderEnabled()`, `openCredentialProviderSettings()`), but not the copy that
   app-created passkeys work only in that app and that attestation/counters are not supported.
7. A passkey created while the app is closed exists only in the native store (and in no backup)
   until the app is next opened with autofill on; the user isn't told this yet.
8. Native guard: `clear()` doesn't yet refuse while `getUnsyncedPasskeys()` is non-empty; the
   sync-before-wipe contract is on the JS caller.

## Tests

`android/src/test/.../PasskeyCoreTest.kt` (JUnit, JVM): CBOR attestation object and COSE key
against hand-computed vectors, authData layout and flags, clientDataJSON, signature verification
with the public key (and via PKCS#8 round trip), rpId-vs-origin rules incl. public suffixes and
lookalike domains, app binding, browser-origin rules, `allowCredentials` filtering, request
parsing, allowlist filtering. Run:
`cd android && ./gradlew :vault-autofill:testDebugUnitTest`
(the project has no `testReleaseUnitTest` task; library modules expose `testDebugUnitTest`).
