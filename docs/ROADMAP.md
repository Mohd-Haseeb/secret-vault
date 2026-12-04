# Roadmap

## Current state

Shipped (see `AGENTS.md` → Current product features for the full list):

- vault list with search, tags, collections, sorting, pins, multi-select batch actions; tablet/desktop-window layout
- detail, editor, custom text/hidden fields, and templates (login, card, Wi-Fi, API key, SSH key, bank account, note, secret), passkey entries
- 30-day Recently Deleted (`TrashScreen`) with restore, permanent delete, and auto-purge
- password generator, strength meter, password history, password health (including expiring cards & old API keys), 2FA (TOTP)
- clipboard auto-clear + immediate wipe on vault lock, delete + undo, lock overlay, screenshot blocking
- Android autofill (fill, save prompt, keyboard suggestions, 2FA), verified apps,
  passkeys (with re-registration replacement) and passwords (+ "Search Secret Vault…" picker) in Android's sign-in sheet (14+), Quick Settings tile, shortcuts
- encrypted manual backup & restore (v1 PBKDF2-SHA256 & v2 Argon2id), automatic encrypted backups to a chosen folder (SAF on Android, security-scoped folder bookmark on iOS), post-recovery orphaned secret scanner
- import from other password managers (preserving custom hidden fields, SSH keys, and bank items)
- first-run onboarding
- iOS AutoFill extension (passwords, 2FA, and passkeys on iOS 17+) and Wi-Fi join behind build flags (unverified until a signed build)

## Short-term priorities

### 1. Real build validation

- validate auth-on-reveal, screenshot blocking, clipboard and lock timeouts on device
- verify release builds have no INTERNET permission (`aapt dump permissions`) and that SAF
  backups, sharing and the camera still work
- passkey interop with real sites/browsers (`docs/PASSKEYS.md`)
- first signed iOS build (autofill extension, Wi-Fi join)

### 2. Automated tests

Covered: settings persistence, delete + undo, 30-day trash & batch actions, lock timing & clipboard wipe,
import (incl. custom hidden fields & SSH/bank), backup v1 (PBKDF2) & v2 (Argon2id), password/file checks,
autofill toggle, one-tap autofill saves, passkeys & replacement sync, onboarding logic, index & orphan recovery,
duplicates + merge, common passwords, passphrases, list sorting/filtering/search (`listLogic`), deep-link parsing,
and full screen render/interaction tests across VaultList (iOS + Android compact search bar + Codes view + batch select),
SecretDetail, SecretEditor (incl. custom fields), Trash, Settings, PasswordGenerator, TotpScan, Import, Backup,
PasswordHealth (incl. expiring cards & old API keys), and Duplicates.

### 3. Release polish

- better settings copy
- more polished empty/loading states

## Deferred backlog

### Advanced organization

- multiple collections per secret
- nested folders
- favorites beyond pinned

### Auditability

- local-only action log

### Platform

- passkeys and verified apps on iOS

## Decision principles

- do not add features that weaken the local-only posture casually
- do not add backend-dependent flows unless explicitly requested
- prefer reliability and clarity over feature count
