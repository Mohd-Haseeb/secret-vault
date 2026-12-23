# Google Play listing and submission

Everything Play Console asks for, with the answers for Secret Vault. Store text and images live
in `fastlane/metadata/android/en-US/` (the layout `fastlane supply` and most upload tools read),
so they can be pasted by hand today or uploaded by a tool later.

## Store listing (Grow users → Store presence → Main store listing)

| Field | Source | Limit |
| --- | --- | --- |
| App name | `title.txt` ("Secret Vault: Password Manager") | 30 |
| Short description | `short_description.txt` | 80 |
| Full description | `full_description.txt` (Play renders the `<b>` tags) | 4000 |
| App icon | `images/icon.png`, 512×512 | |
| Feature graphic | `images/featureGraphic.png`, 1024×500, no alpha | |
| Phone screenshots | `images/phoneScreenshots/` (8), 1080×1920 | 2–8 |
| 7-inch tablet screenshots | `images/sevenInchScreenshots/` (3), 1440×2560 | up to 8 |
| 10-inch tablet screenshots | `images/tenInchScreenshots/` (3), 1440×2560 | up to 8 |
| Release notes (versionCode 10) | `changelogs/10.txt` | 500 |

The listing must match the app. Passkeys are left out of the description until they are verified
on a device (`docs/PASSKEYS.md`); add them then. The same goes for the features added on 2026-12-22
(vault password, attached files, card autofill, reminders, Google Authenticator import, moving to a
new phone): see `docs/ROADMAP.md`.

## Store settings

- **App category:** Tools (Productivity also fits). **Tags:** Password manager, Security.
- **Contact details:** an email address is required and is shown publicly; use a dedicated
  support address. Website is optional.

## App content (Policy and programs → App content)

- **Privacy policy:** required (the app requests the camera). Host `docs/PRIVACY.md` at a public
  URL (GitHub Pages, or the repo page if the repo is public) after filling in `[contact email]`.
- **Ads:** No, the app contains no ads.
- **App access:** "All functionality is available without special access". No account or login.
  Reviewers need a device screen lock to unlock the vault and to try autofill.
- **Content rating:** IARC questionnaire, category "All Other App Types" (utility). Answer No to
  violence, sexuality, language, controlled substances, gambling, user-generated content /
  user interaction, location sharing and digital purchases. Expected: Everyone / PEGI 3 / USK 0.
- **Target audience:** 18 and over (or 13+). Don't include children's ages: that brings in the
  Families policy, which doesn't fit a password manager.
- **News app:** No. **Government app:** No. **Health apps:** none. **Financial features:** "My
  app doesn't provide any financial features" (storing card details is not a financial feature).
- **Advertising ID:** No. The app doesn't declare `AD_ID` (check with `aapt2 dump permissions`).
- **Data safety:**
  - "Does your app collect or share any of the required user data types?" → **No**.
  - Why: nothing is sent to the developer or third parties. Release builds have no `INTERNET`
    permission. Backups, Wi-Fi QR images, shared diagnostic reports and copied passwords leave
    the app only when the user sends them through the system share sheet, file picker or
    clipboard. These are user-initiated transfers, not collection by the app (if in doubt,
    check Play's current Data safety help on user-initiated sharing).
  - The form then states "No data collected" and "No data shared". The security-practices
    questions (encryption in transit, deletion requests) are skipped when nothing is collected.
  - If you later add anything that sends data (crash reporting, sync), redo this form first.
- **Permissions:** none need a declaration form. The release build requests `CAMERA` (2FA QR
  scanning), `USE_BIOMETRIC` / `USE_FINGERPRINT`, `VIBRATE`, `DETECT_SCREEN_CAPTURE`,
  `POST_NOTIFICATIONS` and `RECEIVE_BOOT_COMPLETED` (expiry reminders) and
  `ACCESS_NETWORK_STATE` (from a library; there's no `INTERNET`). Autofill and Credential Manager
  providers need no declaration. Don't add `QUERY_ALL_PACKAGES`, exact alarms or storage
  permissions: each needs a declaration Play may reject.

## Release (Test and release)

1. `npx tsc --noEmit && npx jest`, then the manual checks in `docs/RELEASE.md`.
2. Confirm `android.versionCode` in `app.json` is higher than every upload so far (Play Console →
   App bundle explorer). It is 10 (versionName 1.1.0); gaps are fine.
3. `npm run build:android:bundle` (runs `expo prebuild --clean` first) →
   `android/app/build/outputs/bundle/release/app-release.aab`, signed with the upload key in
   `~/.android-signing/`. Copy the AAB and its `dist/sourcemaps/` map somewhere safe.
4. Upload to Internal testing, install from Play on a real phone, smoke-test, then promote.
5. **Personal developer accounts created after 13 Nov 2023** must run a closed test with at least
   12 testers opted in for 14 consecutive days before Production can be requested. Organization
   accounts are exempt. Plan for this before the launch date.
6. Production: staged rollout (for example 20%), watch Android vitals → Crashes and ANRs.

## Refreshing the screenshots

Screenshots are real captures from the Dev variant with fictional demo data, framed by
`scripts/store-assets/compose.py`.

1. Install the Dev variant. If its vault holds anything you want to keep, export a backup first.
   Clear it (`adb shell pm clear com.gravityinfinite.secretvault.dev`), open it and finish
   onboarding.
2. `node scripts/store-assets/make-demo-import.mjs /tmp/demo.json`, push it to the phone's
   Downloads, import it (Settings → Import from another app), then delete the file. Add a Wi-Fi
   entry by hand ("Home Wi-Fi", "Morgan-Home-5G").
3. In the Dev app's Settings, turn off "Block screenshots" (captures are black otherwise). Turning
   off "Require authentication to reveal" saves a fingerprint prompt per screen. Turn both back
   on afterwards.
4. Capture each screen with `adb exec-out screencap -p > raw/<name>.png`, using the names listed
   at the top of `compose.py` (phone: list, detail with password and 2FA code revealed,
   generator, 2FA codes, password health after a check, Wi-Fi "Share network", import, backup).
5. Tablet: `adb shell wm size 1600x2560 && adb shell wm density 320`, **force-stop and reopen the
   app** (the fix for clipped text after a density change needs a device check, see Known issues), capture
   `tab-01-list`, `tab-02-detail`, `tab-03-codes`, then `adb shell wm size reset && adb shell wm
   density reset`.
6. `python3 scripts/store-assets/compose.py raw/` rewrites everything under
   `fastlane/metadata/android/en-US/images/` (needs Pillow, google-chrome and Noto Sans Display).

## Known issues found while capturing (Pixel 10 Pro, Dev build round 11)

- **Clipped text after a display change (fixed 2026-12-22, needs a device check).** After a
  density / font-size change while the app was open (Display size, desktop windowing), text
  measured before the change stayed clipped: section headers read "PINN 2" and "ALL 1". React
  Native doesn't re-measure existing text nodes, so `DisplayRemount` now remounts the screens and
  keeps the navigation state. A screen with typed input stays clipped until it is closed.
- **Backup restore (fixed 2026-12-22, confirmed on a Pixel 10 Pro).** No backup made before
  versionCode 10 could be restored, on Android or iOS: the encrypted data was written as a JSON
  object of bytes instead of base64 (see "Encrypted backup" in `AGENTS.md`). An earlier fix on
  2026-12-08 only covered how the GCM tag is passed when decrypting. Nothing is missing from those
  files, and versionCode 10 opens them. Older versions can't, so tell anyone who has one to update
  before relying on a backup.
