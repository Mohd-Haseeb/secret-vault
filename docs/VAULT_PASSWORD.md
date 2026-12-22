# Vault password

An optional password (or PIN) for Secret Vault itself, separate from the phone's screen lock.

## Why

Without it, every prompt accepts the phone's PIN, pattern or password. Anyone who knows that PIN
(a partner, a child, someone who watched it being typed) can open the vault, and could also add
their own fingerprint. With a vault password, the phone's PIN is never enough.

## What it does

| | Off (default) | On |
| --- | --- | --- |
| Unlock the app | biometrics or screen lock | biometrics (optional) or the vault password |
| Reveal, export, other gated actions | same | same |
| Android autofill and sign-in sheet | biometrics or screen lock | biometrics (optional) or the vault password |
| Phone without a screen lock | the vault can't lock | the vault locks with the password |

- **Biometrics are bound to the fingerprints and faces enrolled when they were turned on.** The app
  reads a random token kept in `expo-secure-store` with `requireAuthentication` (Android: a key
  invalidated by new enrolment, `BIOMETRIC_STRONG`, no device credential; iOS:
  `biometryCurrentSet`). Adding a fingerprint makes the token unreadable: only the password works
  until the user turns biometrics on again, which asks for the password.
- **It is an access gate, not a second layer of encryption.** Values stay encrypted by the phone's
  hardware-backed keystore, as before. It stops someone holding the unlocked phone; it does not add
  protection against someone who has already broken into the phone's operating system. Wrapping
  every value with the password was rejected for now: it would mean rewriting the only copy of
  every secret, and passkey sync, one-tap saves and automatic backups work while the vault is locked.
- **There is no reset.** While biometrics still work, the user can export a backup. After that, or
  with an existing backup, Android users clear the app's data (or reinstall) and restore it. The
  setup screen says to have a backup first. On iPhone the lock screen can erase the vault: see below.
- **It is not in backups** and is not the backup password. A restored vault has none until one is set.

## Storage

- `expo-secure-store` `local-secret-vault.gate`: `{ v: 1, salt, iterations, hash, bio }`.
  `hash` is PBKDF2-SHA256 (600,000 iterations, 16-byte random salt); `bio` is the SHA-256 of the
  biometric token, or null. The password is never stored.
- `local-secret-vault.gate.bio`: the token, readable only after a biometric prompt.
- `local-secret-vault.gate.failures`: wrong attempts in a row.
- Android autofill runs without the app's JavaScript, so `VaultGate.kt` holds its own copy of the
  verifier (encrypted with its own Keystore key) and its own biometric-bound key. The app sends the
  verifier again on every load. A load never re-creates the biometric key: that would trust
  fingerprints added since.
- If the record can't be read, the vault stays locked and offers Retry. It never opens on an error.

## Wrong attempts

Five tries, then a wait: 30 s after the fifth wrong one, then 1 min, 5 min, and 15 min each time. The count is
written before the check, so killing the app doesn't save a try. Waits use monotonic clocks, so
changing the phone's time doesn't shorten them; restarting the app starts the current wait again.
The clock is native (`modules/vault-autofill/clock.ts`): `performance.now()` stops while the phone sleeps.

## Erasing a locked vault (iPhone only)

The iOS Keychain survives uninstalling, so the vault *and* its password are still there after a
reinstall. Dropping only the password on a fresh install would let anyone in by reinstalling, so the
way out has to erase the vault too (`useEraseVault.ts`, `EraseVaultPanel.tsx`).

- Offered on the lock screen after five wrong tries in a row, or when the record can't be read
- Needs Face ID, Touch ID or the passcode, then the word ERASE typed out. An iPhone without a
  passcode can't use it
- Deletes the native autofill copy, reminders, every entry with its values (ids are read from the
  text of every stored index, so a damaged one works too), attached files, the automatic backup key
  and settings. The password record goes last: stopped halfway, what is left stays locked and
  erasing can be run again. Then the app restarts
- Backup files are never touched: they are the way back
- Not on Android, where clearing the app's data does the same

## When autofill's copy can't be updated

The app's own record is saved first, so the change has been made. The result is `ok` with a
`warning` to show; reporting a failure would leave the user trusting the old password. Loading the
app sends the record again. The exception is the first password: autofill must accept it before the
app says it is set.

## Limits

- iOS: the AutoFill extension (off in normal builds) only knows the phone's own prompt, so autofill
  is turned off while a vault password is set.
- `VaultPasswordPrompt` is a `Sheet`. iOS shows only one Modal at a time, so a gated action started
  from inside an open sheet would wait for a prompt that never appears: close the sheet first (as
  `QuickActionsSheet` does).
- Someone who can use the app with a fingerprint can still export a backup. That is intended.
