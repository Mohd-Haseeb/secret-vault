# AGENTS.md

Chrome extension (Manifest V3, TypeScript, esbuild, Vitest) that opens the Secret Vault phone
app's encrypted backups and sends login edits back to the phone as an encrypted changes file.
Read `README.md` first; the app lives in the parent folder (`..`).

## Rules

- **No network, ever.**
  - Keep `connect-src 'none'` in the manifest CSP.
  - Add no `externally_connectable` and no remote code.
  - Add no analytics or crash-reporting SDKs.
  - Sync with the phone goes only through files in a folder the user syncs with a tool they
    chose (e.g. Syncthing). Never add a server, a relay or a local network listener.
- **Keep the permission set as small as it is now.**
  - `host_permissions` stays empty. Site access exists only as `optional_host_permissions`,
    asked for when the user turns on in-page suggestions, after the trade-off is explained.
  - Don't add `<all_urls>`, `tabs` or `clipboardRead`.
  - Don't add content scripts in the manifest. The inline script is registered at runtime,
    and only while the permission is granted.
- **Nothing decrypted goes to disk.**
  - `chrome.storage.local`: only the encrypted backup text, the change log encrypted with the
    vault key, the wrapped device-unlock key, non-secret facts and settings.
  - Key: `chrome.storage.session` only.
  - Decrypted vault: the service worker's memory only.
- **Pages get metadata.** Secret values go to a page one at a time, on a user action
  (`reveal`, `fill`). Never return passkey private keys.
- **The worker checks every sender.**
  - Extension pages pass by URL prefix; the offscreen document by its exact URL.
  - Content scripts may send only `inline-*` messages, from a tab, and get answers only for
    their own frame's site. Matching logins only, no "fill anyway", secure pages only.
  - Don't relax these checks.
- **The inline script acts only on trusted events.** Its list lives in a closed shadow root.
- **Injected functions are serialized** by `chrome.scripting`
  (`src/fill/fillPage.ts`, `src/fill/fillCard.ts`).
  - They must not import anything or use module-level helpers.
  - Keep the build target modern so esbuild injects no helpers.
  - Keep the origin re-check, the `new-password` exclusion and the no-submit rule.
- **Ports must match the app.**
  - Files: `src/shared/backup.ts`, `vault.ts`, `sites.ts`, `totp.ts`, `changes.ts`,
    `strength.ts`, `health.ts`, `generator.ts`, `data/`.
  - Match the app's limits, sanitizing, the `isAppPackage` lists and the
    exact-domain-or-subdomain rule.
  - Read the app's sources before changing these files.
- **Don't change the backup format here.** The app owns it. The app also owns the changes
  format: change it on both sides together, bump its `version`, and regenerate the app's
  fixture (`scripts/generate-changes-fixture.ext-test.ts`).
- **Write-back is logins only.** Creates and edits, never deletes. Every edit carries
  `baseUpdatedAt` so the app can detect conflicts. Websites are normalized in the worker
  (`cleanFields`), not only in the popup.
- **Device unlock:** the RP is the extension origin. Keep the warning about who can pass the
  computer's check and about Google Password Manager syncing the passkey.

## Commands

```bash
npm run check   # typecheck (src and test), vitest, build
npm run build   # dist/ (load unpacked)
```

After a rebuild, reload the extension in `chrome://extensions`. Until then, a test profile
keeps running the old service worker while pages and offscreen documents load the new code.
