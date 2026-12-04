# Roadmap

## Current state

Shipped (see `AGENTS.md` → Current product features for the full list):

- vault list with search, tags, collections, sorting, pins; tablet/desktop-window layout
- detail, editor and templates (login, card, Wi-Fi, API key, note, secret), passkey entries
- password generator, strength meter, password history, password health, 2FA (TOTP)
- clipboard auto-clear, delete + undo, lock overlay, screenshot blocking
- Android autofill (fill, save prompt, keyboard suggestions, 2FA), verified apps,
  passkeys and passwords in Android's sign-in sheet (14+), Quick Settings tile, shortcuts
- encrypted manual backup & restore, automatic encrypted backups to a chosen folder
- import from other password managers
- first-run onboarding
- iOS AutoFill extension and Wi-Fi join behind build flags (unverified until a signed build)

## Short-term priorities

### 1. Real build validation

- validate auth-on-reveal, screenshot blocking, clipboard and lock timeouts on device
- verify release builds have no INTERNET permission (`aapt dump permissions`) and that SAF
  backups, sharing and the camera still work
- passkey interop with real sites/browsers (`docs/PASSKEYS.md`)
- first signed iOS build (autofill extension, Wi-Fi join)

### 2. Automated tests

Covered: settings persistence, delete + undo, lock timing, clipboard timing, import,
backup, autofill toggle, passkeys, onboarding logic. Still missing:

- sorting, tag and collection filtering (VaultList logic)
- deep-link parsing (`src/navigation/linking.ts`)
- screen render tests (list, detail, editor, import, backup)

### 3. Release polish

- better settings copy
- more polished empty/loading states

## Deferred backlog

### Advanced organization

- multiple collections per secret
- nested folders
- favorites beyond pinned

### Data recovery

- a recovery flow for a malformed metadata index (today the app refuses to overwrite it)

### Auditability

- local-only action log

### Platform

- passkeys and verified apps on iOS

## Decision principles

- do not add features that weaken the local-only posture casually
- do not add backend-dependent flows unless explicitly requested
- prefer reliability and clarity over feature count
