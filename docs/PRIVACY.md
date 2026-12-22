# Secret Vault privacy policy

Effective date: 22 December 2026

Secret Vault ("the app") is a password manager made by Gravity Infinite ("we"). This policy
explains what the app does with your information. The short version: **we don't collect any of
it.** Everything you store stays on your device.

## What the app stores, and where

Everything you put in Secret Vault (logins, passwords, 2FA keys, cards, notes, Wi-Fi networks,
passkeys, ID documents, attached files and other secrets, plus their names, tags and folders) is
stored only on your device:

- Secret values are encrypted with keys held by your device's secure hardware (Android Keystore
  or the iOS Keychain).
- Attached files are encrypted, each with its own key, and those keys are kept in the same secure
  storage.
- If you set a vault password, the app stores only a salted hash of it, never the password.
- App settings and non-secret details (for example which entries are pinned) are stored in the
  app's private storage on the device.

We have no servers, and the app has no user accounts. On Android, release builds of the app do
not have the internet permission, so the operating system prevents the app from connecting to
the internet at all.

## Information we collect

None. The app has no analytics, advertising, tracking or crash-reporting libraries, and it does
not send your data, usage information or device identifiers to us or to anyone else.

## When information leaves the app

Information leaves Secret Vault only when you choose to send it:

- **Backups.** If you export a backup or turn on automatic backups, the app writes an encrypted
  backup file to the place you pick (for example a folder on your phone, or a folder of a
  cloud-storage app you use). The file is encrypted with a backup password you choose and can't
  be read without it. If you pick a cloud-synced folder, that provider's app uploads the file
  under its own privacy policy. For automatic backups, a key derived from your backup password
  is kept in the device's secure storage so the app can write backups without asking each time;
  the password itself is never stored.
- **Autofill and passkeys (Android).** If you turn on autofill, your logins are copied into a
  second encrypted store on the device so Android's autofill and sign-in sheet can offer them.
  A login is filled into another app or website only after you choose it and confirm with your
  fingerprint, face, screen lock or vault password. Turning autofill off erases that copy. Payment
  cards are copied there only if you also turn on "Fill payment cards", and turning that off erases
  them.
- **Sharing and copying.** When you copy a password, share a Wi-Fi QR code image, open an attached
  file in another app or join a Wi-Fi network, that information goes to the clipboard, the app you
  share with, or the system Wi-Fi settings. Copied items are cleared from the clipboard after a timeout you can set.
- **Moving to a new phone.** The app makes an encrypted backup file locked with a one-time code and
  opens the share sheet. You choose how to send it, and the code is shown only on your screen.
- **Emergency sheet.** If you print it or save it as a PDF, it goes to the printer or app you pick.
  It contains no passwords.
- **Diagnostic report.** The app keeps a short local log of app errors. It never writes your
  entries into it, and it strips things like quoted text, web addresses, email addresses and
  long numbers from error messages. It is never sent automatically. If you tap "Share diagnostic report" in Settings, the report (with the app
  version, operating system version and phone model) opens in your device's share sheet, and you
  decide whether and where to send it.

## Importing from other apps

When you import an export file from another password manager, the app reads that file once,
saves its entries into your vault on the device, and deletes its own temporary copy. The app
reminds you to delete the original file, which is not encrypted.

## Changes from Secret Vault for Chrome

If you use the companion Chrome extension, logins you add or edit there are saved in an
encrypted changes file in your backup folder (or a file you move yourself). The app looks for
that file in the backup folder, shows you what changed, and applies only what you confirm with
your fingerprint, face or screen lock. It then deletes the file. It remembers only the ids of
the changes it has handled, and includes them in your encrypted backups so the extension knows
they are done. No network is used: any syncing between your phone and computer is done by an
app you choose.

## Permissions

- **Camera:** only to scan 2FA (authenticator) QR codes. Images are processed on the device and
  are not saved.
- **Biometrics / fingerprint:** to unlock the vault and confirm sensitive actions. Your biometric
  data is handled by the operating system and is never available to the app.
- **Vibration:** for haptic feedback.
- **Notifications and running at startup:** only for expiry reminders, which are off until you turn
  them on. A reminder never says which entry it is about, and running at startup only sets the
  reminders again after the phone restarts.
- **Screen capture detection:** part of the screenshot-blocking feature. Nothing is recorded or
  reported.
- **Network state:** included by a system component. Release builds can't use the network.

## Data deletion

Because your data never leaves your device unless you send it, you are in full control of it.
You can delete entries in the app. On Android, uninstalling the app (or clearing its data) removes
the vault from the device. On iPhone, iOS may keep items in the Keychain after an app is deleted, so
delete your entries, and empty Recently deleted, before you remove the app. If you forget your vault
password on iPhone, you can erase the vault from the lock screen. Backup files you exported are kept
wherever you saved them until you delete them.

## Children

Secret Vault is a general-audience utility and is not directed at children.

## Changes to this policy

If this policy changes, we'll update this page and its effective date. Because the app collects
nothing, we don't expect changes that affect your data.

## Contact

Questions about this policy: [contact email]
