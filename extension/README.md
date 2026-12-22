# Secret Vault for Chrome and Firefox

A browser extension (Chrome, and Firefox 149 or later) that gives you the passwords from the Secret Vault phone app in the
browser, without a server, an account or any network access. It opens the app's encrypted
backup file (`.svbackup`). Logins you add or edit in the browser go back to the phone as an
encrypted changes file (`.svchanges`), which the app applies after you review them. The phone
stays the main copy.

## How it works

1. On the phone, Secret Vault → Backup writes an encrypted `.svbackup` file, by hand or
   automatically to a folder.
2. The extension loads that file, either picked by hand or read from the backup folder.
   It works with the folder if a tool the user chose (Syncthing, Google Drive for desktop…)
   syncs it to the computer. The extension itself never syncs anything.
3. Unlocking with the **backup password** (or a fingerprint, face or PIN once set up)
   decrypts it in memory. The popup lists items, fills logins and cards into the current tab,
   copies values and shows 2FA codes.
4. **Write-back.** A login added or edited in the popup is shown at once, marked "Not on
   phone", and recorded in an encrypted change log. The extension writes the log to
   `SecretVault-changes-<browser id>.svchanges` in the backup folder (or saves it as a
   download). The phone app finds it in the backup folder (or the user picks it on the
   Backup screen), shows what changed, and applies what the user confirms after device auth.
   Its next backup lists the handled change ids (`handledChanges`), and the extension then
   drops those changes from its log.

### Sync with the phone over Wi-Fi

The app has no network permission, and this stays true. Syncthing (or any folder-sync tool)
moves the backup folder between the phone and the computer over the local network. The
manager page walks through the setup: share the app's automatic-backup folder with Syncthing,
then pick the same folder in the extension with write access.

## Security model

- **No network.** The extension-page CSP sets `connect-src 'none'` (checked: `fetch` fails).
  There is no remote code, no `externally_connectable` and no analytics.
- **Page access is opt-in.**
  - By default: `activeTab` + `scripting`. The extension touches a page only after the user
    clicks the toolbar button, uses the shortcut or the right-click "Fill from Secret Vault",
    and only that tab.
  - **In-page suggestions** (off by default) ask for the optional host permission on secure
    sites (`https://*/*`, `http://localhost/*`, `http://127.0.0.1/*`). The manager page
    explains the trade-off before asking. With it, a small content script runs on those
    pages to spot sign-in fields. It shows names and usernames of matching logins in a
    closed shadow root the page can't read. It reacts only to trusted (user) events. The
    worker answers it only for the frame's own site, with matching logins only, and never
    offers "fill anyway". Turning it off removes the permission and the script.
  - With that permission, cards can also be filled into the card frames of Stripe, Braintree
    and Adyen.
- **At rest (`chrome.storage.local`).**
  - The backup file as the app wrote it, still encrypted, without its attached files (they stay
    on the phone).
  - The change log, encrypted with the vault key (AES-GCM).
  - The fingerprint-unlock record: the vault key wrapped with a key derived from the
    WebAuthn PRF output, plus the credential id and salt.
  - Non-secret facts (file name, dates, item count, a random browser id) and settings.
  - Nothing decrypted is ever written to disk.
- **Unlocked:** the derived key is in `chrome.storage.session` (memory only, extension
  contexts only, cleared when Chrome closes). The decrypted vault lives only in the service
  worker's memory. Pages receive metadata, and one value at a time when the user copies or
  fills it. Passkey private keys are never returned.
- **Fingerprint, face or PIN unlock** (optional) uses WebAuthn with the PRF extension. The
  relying party is the extension's own origin, so the credential works nowhere else. If
  anyone can pass this computer's check, they can open the vault without the backup password,
  and the UI says so. If Chrome saves the passkey to Google Password Manager, it syncs to the
  Google account; the UI warns about this too. Changing the backup password makes the record
  stale, and it must be set up again.
- **Locks** after the chosen idle time (checked by timestamp on every use, with an alarm as a
  backstop), when the computer's screen locks, when Chrome closes, or on demand.
- **Fill safety.** A login is filled only after its saved websites are checked against the
  tab's domain. The rule is the app's: exact domain or a subdomain of it, and an Android app
  id never matches a web page. Filling anywhere else, or on a plain-`http` page, needs an
  explicit "Fill anyway". The injected code re-checks the frame's origin before it writes
  anything, never fills `new-password` fields and never submits forms.
- **After a fill**, if the login has a 2FA key and the page had no code field, the current
  code is copied (setting, on by default) and cleared like other copies.
- **Clipboard:** copies are cleared after 30 s by default, through an offscreen document. Like
  the app on Android, the clear is blind: without the "read clipboard" permission, it can't
  check that the clipboard still holds our value.
- **Write-back trust.** The changes file is encrypted with the loaded backup's key, with its
  own AAD (`secret-vault-changes:v1`), so it can't pass for a backup and a backup can't pass
  for it. The app decrypts it with its stored automatic-backup key or the backup password,
  parses it strictly and applies changes only after device auth. Only logins can be created
  or edited. An edit carries the `updatedAt` it was made against, so the app flags a login
  that changed on the phone in the meantime.
- **Trade-off, stated in the UI:** on a computer the vault is protected only by the backup
  password, not by the phone's secure hardware. Backups use PBKDF2-SHA256 with 600,000
  iterations (about 0.4 s in WebCrypto), or Argon2id (about 1.2 s with `@noble/hashes`).

Permissions: `storage`, `activeTab`, `scripting`, `alarms`, `idle`, `offscreen`,
`clipboardWrite`, `contextMenus`; optional host access for in-page suggestions. Chrome lists
`clipboardWrite` as "Modify data you copy and paste". The extension needs it to clear the
clipboard without a click.

## Develop

Node 22+.

```bash
npm install
npm run check      # typecheck, tests, Chrome and Firefox builds
npm run watch      # rebuild on change (inline source maps)
npm run zip        # dist/ → secret-vault-extension.zip for the Chrome Web Store
npm run build:firefox   # dist-firefox/
npm run zip:firefox     # dist-firefox/ → secret-vault-extension-firefox.zip
```

Load it in Chrome: `chrome://extensions` → Developer mode → **Load unpacked** → `dist/`.
After a rebuild, press the reload button on the extension card: Chrome keeps running the
old service worker until then.

Load it in Firefox: `about:debugging` → This Firefox → **Load Temporary Add-on** →
`dist-firefox/manifest.json`. Firefox removes it when it closes.

### Firefox differences

`scripts/manifest.mjs` derives the Firefox manifest from the Chrome one; the code is shared and
detects features (`src/shared/browser.ts` has the few that can't be detected).

- No folder access: pick the backup file again after each new backup, and save changes files as
  downloads.
- No fingerprint, face or PIN unlock: Firefox doesn't accept an extension's own origin in WebAuthn.
- Extensions aren't told when the screen locks, so only the idle time locks the vault. The UI
  says so.
- The clipboard is cleared from the background page; there is no offscreen document.
- Mozilla's add-on site asks for the source code with a bundled upload.

### Layout

| Path | What |
| --- | --- |
| `src/background/` | service worker: message router, session and lock, storage, fill, change log, device unlock, clipboard clear |
| `src/popup/` | toolbar popup: unlock, search, fill, copy, 2FA codes, add/edit logins |
| `src/manager/` | setup and settings page: load file or folder, changes waiting, password health, sync help, device unlock, suggestions |
| `src/unlock/` | small window for the fingerprint check (WebAuthn takes focus, which would close the popup) |
| `src/inline/` | the opt-in content script (in-page suggestions) |
| `src/offscreen/` | writes and clears the clipboard |
| `src/fill/fillPage.ts`, `fillCard.ts` | functions injected into the page; they must stay self-contained |
| `src/shared/backup.ts` | `.svbackup` / `.svchanges` envelope (port of the app's `src/backup/backupCrypto.ts`) |
| `src/shared/vault.ts` | payload parsing (port of `backupData.ts`), summaries, search |
| `src/shared/changes.ts` | change log and changes-file payload (the app's `src/backup/changesData.ts` parses it) |
| `src/shared/sites.ts` | domain matching (port of `CredentialMatcher.kt` / `sites.ts`) |
| `src/shared/totp.ts` | 2FA codes (port of the app's `src/vault/totp.ts`) |
| `src/shared/strength.ts`, `health.ts`, `generator.ts`, `data/` | strength meter, password health, generators, common-password set and EFF wordlist (ports) |
| `src/shared/folder.ts` | backup folder (File System Access API, handle in IndexedDB), changes-file write |
| `src/shared/webauthn.ts` | WebAuthn PRF setup and check |
| `test/` | Vitest; `test/fixtures/` were written by the app's own backup code |

### Keep in step with the app

The `src/shared/` ports must match the app (the parent folder, `..`):

- the backup format and its limits
- the payload sanitizing rules, and `handledChanges`
- the changes-file payload (`src/backup/changesData.ts` in the app)
- the `isAppPackage` lists and the domain-match rule
- TOTP parsing
- the common-password set, strength scoring, health rules, generators and the EFF wordlist

When the app's backup format changes, regenerate the fixtures with
`scripts/generate-fixtures.app-test.ts` (instructions inside) and run the tests. When the
changes format changes, regenerate the app's fixture with
`scripts/generate-changes-fixture.ext-test.ts`. Icons are made from the app's launcher icon by
`scripts/make-icons.py`.

## Tested so far

- Unit tests:
  - opens files the app wrote: v1, v2 Argon2id, and two automatic backups sharing one salt
  - wrong passwords and tampered files are rejected; envelope validation
  - domain-matching edge cases; RFC 6238 TOTP test vectors
  - login filling in jsdom: shadow DOM, two-step sign-in, one-digit-per-box 2FA inputs,
    a wrong-origin refusal
  - card filling: autocomplete and label hints, month/year selects, combined expiry formats
  - change log: create, chained edits, app ids kept, handled and orphaned changes, strict
    parsing, the changes file round trip
  - strength, health, generators, card expiry parsing
- The app's tests (`__tests__/browserChanges.test.ts`) open a changes file this extension
  wrote, with the backup password and with the automatic-backup key.
- End to end in headless Chromium, through the real service worker (a test copy with host
  access granted up front):
  - import, unlock and lock; a newer automatic backup loads without the password
  - no secrets in `storage.local` or in list results; the CSP blocks `fetch`
  - the clipboard is cleared by the alarm
  - save and edit logins; validation; cards refused; the changes file is encrypted, and the
    app's code opens it and plans the changes
  - password health and the strength meter
  - login fill on a matching page; a mismatch asks first; card fill
  - in-page suggestions: the script registers, a trusted click shows the list, the keyboard
    picks a login and fills it
  - fingerprint unlock with a virtual authenticator (PRF): set up, lock, unlock; a wrong PRF
    value is refused

**Not yet tested in Firefox:** anything in a running browser. It builds, and `web-ext lint` reports
no errors.

**Not yet tested** (needs a person at a real Chrome):
- filling on real sign-in pages and real payment forms (incl. Stripe frames)
- the keyboard shortcuts and the right-click menu
- the folder-permission prompts, and whether Chrome keeps folder access across restarts
- Windows Hello, Touch ID or a security key for fingerprint unlock (PRF support varies)
- the whole Syncthing round trip with the phone
- auto-lock when the screen locks

## Not in this version

- **Deleting items, or editing anything but logins, in the browser.** Do that on the phone.
- **Cross-origin login iframes** without site access: `activeTab` reaches only the tab's own
  origin, so copy/paste is the fallback there.
- **Passkeys.** They stay on the phone; Chrome's "Use a phone or tablet" option covers them.
