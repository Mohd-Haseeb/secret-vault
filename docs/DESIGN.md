# Design

How Secret Vault looks and behaves. Every screen follows this; read it before changing UI.

## Who we design for

People who want their passwords and private notes on their phone and nowhere else. Most open
the app for a few seconds to copy something or let autofill do it, so the app has to be
**fast to scan, impossible to misread, and calm**. A few users set things up once (autofill,
backup) and need clear step-by-step guidance for that.

## Principles

1. **Speed to the secret.** Search is always one tap away; copying is one tap from the list or
   the detail screen. Long-press a list row for quick actions.
2. **One primary action per screen.** Lime (`colors.accent`) marks *the* primary action and
   selected state only. Everything else is neutral.
3. **Progressive disclosure.** Show the common path; tuck options away (filters in a sheet,
   generator options collapsed, explanations in section footers).
4. **Say what happened.** Every action gives feedback: a toast (`statusMessage`) plus a light
   haptic. Destructive actions confirm first and offer Undo where the data model allows.
5. **Trust through plain language.** Explain security choices in one sentence, in the UI,
   where they are made ("Your vault never leaves this device"). No jargon in titles.
6. **Accessible by default.** Touch targets of at least 48 dp, labels on every icon button,
   text that scales with the system font size, nothing conveyed by colour alone.

## Visual language

- Light and dark themes (Settings → Appearance: System, Light, Dark; stored in AsyncStorage
  `ui.appearance`, default System, dark when the device reports nothing). Dark is the brand
  look: navy background (`colors.background`), cards in `colors.surface`, raised controls in
  `colors.surfaceRaised`, lime accent. Light uses the same tokens with a pale grey background,
  white cards and a deep lime-green accent with white on it (bright lime can't carry text on
  white). Status colours (`success`, `warning`, `error`, `info`) only for meaning. Light accent is
  `#426f00`: it reaches 4.5:1 as text on all three surfaces (the contrast test checks accent and
  status colours as text, the unselected switch outline, and `onAvatar` on every avatar colour).
  On Android 12+ the accent and surfaces come from the wallpaper instead (`src/materialYou.ts`,
  Settings → Appearance → Use wallpaper colours, on by default); status hues stay, and the same
  contrast rules apply (`__tests__/materialYou.test.tsx`).
  Floating surfaces get a soft shadow on light only (the FAB at 0.22 opacity, solid toasts and the
  undo banner via `GlassSurface solid`); dark stays flat.
- **Theming pattern** (`src/theming.tsx`): never import colours or text styles from
  `src/theme.ts` into a component. Declare styles with
  `const useStyles = makeStyles(({ colors, textStyles }) => ({ ... }))` at module level and call
  `const styles = useStyles()` at the top of the component (before any early return); read
  inline colours with `const { colors, dark } = useTheme()`. Styles are built once per theme object.
  Blur/glass tints follow `dark`. Exceptions: things drawn over the camera use
  `themes.dark.colors` (the preview is dark in both themes); QR codes stay black on white.
  The choice is applied with `Appearance.setColorScheme`, so Android dialogs (`values-night`
  colours in the vault-autofill module), the keyboard and system sheets follow it. The splash
  screen stays navy in both themes.
- **Colour tokens only** (`src/theme.ts`, a `lightColors` and a `darkColors` palette with the
  same keys); no raw hex/rgba in screens or components. Both palettes pass the contrast test:
  - `outline` for the edges of interactive controls (text fields, unselected chips, segmented
    track, secondary buttons, search field). It is at least 3:1 against `background`, `surface`
    and `surfaceRaised` (WCAG 1.4.11; `__tests__/themeContrast.test.ts` checks it with
    `contrastRatio()`). `border` is for decorative hairlines and separators only (~1.3:1).
  - `accentTintSubtle` / `accentTint` / `accentTintStrong` (selected rows, icon rings, selected
    chips) and `accentTintBorder`; `pressedOverlay` (rows) / `pressedOverlayStrong` (icon
    buttons) and `ripple` (Android); `warningBg` plus `infoBorder` / `successBorder` /
    `warningBorder` (callouts); `scrim` (sheet backdrop, camera dim); `glass`, `glassBorder`,
    `glassTint` (GlassSurface); `onAvatar` (monogram letter).
- **Text**: use `textStyles` from `useTheme()` / `makeStyles` (largeTitle, title, headline, body, callout,
  subhead, footnote, caption, sectionHeader, mono). No ad-hoc font sizes in screens.
- **Type roles** (always the token, never a raw size; all scale with system font size):

  | Role | Token |
  | --- | --- |
  | Large title (iOS large header, TOTP code) | `largeTitle` (30) |
  | Navigation header title | `headline` (17) |
  | Screen/hero title, sheet title, empty-state title, onboarding title | `title` (22) |
  | Section header | `sectionHeader` |
  | Callout / card title | `headline` |
  | Row title (lists, pending saves) | `body` + weight 600 |
  | Row subtitle, helper, section footer, field error | `footnote` |
  | Paragraph (onboarding, import intro, notes) | `body` (muted colour for explanations) |
  | Empty-state / sheet / callout body | `subhead` |
  | Button, FAB | `label` (15/700) |
  | Chip, tag, banner action | `labelSmall` (13/700) |
  | Toast / banner text, segmented tab | `callout` (+600) |
  | Badge, counts, timestamps | `caption` |
  | Secrets, codes, passwords | `mono` |

- **Layout**: `layout.gutter` (16) screen padding, `layout.sectionGap` (24) between sections,
  rows at least `layout.rowHeight` (56). Content max width `layout.maxContentWidth` on wide
  windows (centred). Secrets and codes use `textStyles.mono`.
- **Icons**: Ionicons, outline style in rows, filled for status.
- **Motion**: see the Motion section below; tokens in `ui/motion.ts`; no decorative animation.
- Opaque surfaces for anything that floats over content (toasts, sheets, banners).
- **Material 3 Expressive** (Android 16 look): grouped rows are separate tiles 2 dp apart with
  24 dp outer and 6 dp inner corners (`Section`); circular icon containers; M3 switches with a
  check in the thumb (`ui/Switch`); filter chips with 8 dp corners and a tonal selected state
  with a checkmark; buttons square their corners slightly while pressed.

## Ergonomics (thumb zone)

Phones are tall; the top corners are the hardest place to reach. Primary actions go at the
bottom:

- Vault list: `Fab` "New" bottom-right ("Add code" in the 2FA codes view); on compact Android
  windows an M3 search bar replaces the header and holds the settings button. The
  Passwords / 2FA codes switch is the one deliberate top-left control (the search bar's leading
  slot, or `headerLeft`): it's a mode change, not a frequent action. The standalone password generator lives in
  Settings → Data and the app-icon shortcut (the editor has its own).
- Entry detail: `Fab` "Edit" bottom-right (pin stays in the header).
- Editor: full-width Save bar at the bottom that rides above the keyboard.
- Lock screen: Unlock button near the bottom.

## Passkeys

- Passkey entries use `finger-print-outline` and appear as a "Passkey" type filter, but not in
  the "New item" menu or the editor's type picker (they come from Android's sign-in sheet).
- No copy button, no reveal, no password history: the private key is never shown. The detail
  screen has a "Passkey" section (site or app, account), the sentence "Signs you in to <site>
  without a password. Works through Android's sign-in sheet.", and Activity shows "Last used".
- Settings → Autofill has a "Passkeys and sign-in sheet" step (Android 14+ only) in the
  checklist; only the next unfinished step is lime.

## Components (`src/components/ui`)

| Component | Use for |
| --- | --- |
| `Section` | Grouped rows (M3 segmented tiles) with an optional header and footer. |
| `ListRow` | A row: icon/leading, title, subtitle, value, switch, chevron, destructive. |
| `Button` | `primary` (one per screen), `secondary`, `tertiary` (text), `destructive`. |
| `TextField` | Labelled input with error/helper, `secureToggle`, `mono`, `trailing` slot. |
| `Sheet` | Bottom sheet for choices, filters, quick actions, QR codes. |
| `EmptyState` | Icon, title, body and actions for empty lists and screens. |
| `Callout` | In-flow notice (setup steps, warnings). Not a toast. |
| `SegmentedControl` | Choose one of 2 to 5 short options. |
| `Switch` | M3 switch (used by `ListRow`; use it instead of React Native's `Switch`). |
| `Fab` | The floating primary action (vault list "New"). |
| `haptics` | `selection`, `light`, `success`, `warning`. Fire-and-forget. |

Older shared components still used: `IconButton`, `Monogram`, `GlassSurface`. Filter chips are
`FilterChip` in `src/components/vault/FilterControls.tsx`.

Primitive behaviour worth knowing:

- `Button` labels wrap to two lines rather than truncating (large font sizes); never set a
  fixed `height` on a button, only `minHeight`.
- `ListRow` `value` sits on the right (up to 2 lines) and moves under the title from font scale
  1.3 up. Keep values short anyway.
- `SegmentedControl` highlights nothing when `value` matches no option (e.g. a custom length).
- `Callout`'s close button is a 48 dp target.
- `Fab` keeps clear of the right safe-area inset (landscape navigation bar).
- Fixed-size boxes that hold text (score ring, badges) grow with `fontScale` or cap the text with
  `maxFontSizeMultiplier`; prefer `minWidth` / `minHeight`.

## Patterns

- **Copy**: tap a field row (or its copy button) → call the vault action → it shows the toast;
  add `haptics.success()` on success.
- **Reveal**: eye toggle per secret field; revealed values in `textStyles.mono`; cleared when
  `lockVersion` changes.
- **Delete**: `Alert` confirm with a destructive button → `deleteSecret` → Undo banner.
- **Confirmations**: use `useConfirm()` from `src/components/ui` (wraps `Alert.alert`; the
  confirm does nothing if the vault locked while the dialog was open; `actions` gives several
  choices). Don't call `Alert.alert` directly for destructive actions, and never put an entry's
  name or site in dialog text: an Alert can't be dismissed on lock and would show it above the
  privacy screen.
- **Lock**: the overlay shows a failed unlock inline ("Try again") and scrolls on short windows.
  The editor drops its draft on lock and closes after unlock ("Editing was closed when the
  vault locked.").
- **Dialogs (Android)**: `Alert.alert` and the autofill dialogs share one Material 3 style
  (`SecretVault.AlertDialog` in the vault-autofill module, applied to the app theme by
  `plugins/withModernDialogs.js`): 28 dp corners, raised surface (navy in dark, white in
  light), sentence-case accent text buttons. React Native draws alert titles on one line, so keep titles short (about 24
  characters) and put names and details in the message.
- **Leaving with unsaved edits**: "Discard changes?" alert (`usePreventRemove`).
- **Lists**: section header with count; `EmptyState` for empty and no-results cases, each with
  a way forward (add, clear filters).
- **Setup nudges**: at most one `Callout` at a time on the vault list, dismissible. Priority:
  backup failed (danger, not dismissible, "Tap to fix") > backups not set up (only with at least
  one entry; dismissing hides it for 7 days, a year after turning backups off on purpose) >
  autofill.
- **Setup checklists**: numbered steps with a status icon; only the next unfinished step's
  button is lime.
- **Sheets and locking**: always use `Sheet` (not a raw `Modal`): it closes itself when the vault
  locks, because a Modal window would otherwise draw above the lock overlay. It also closes
  (instantly) when its screen loses focus, so close a sheet before navigating if you want the exit
  animation. Sheets pad for the keyboard on both platforms (Android is edge-to-edge).
- **Lock and screen readers**: while the vault loads or is locked, everything except
  `VaultLockOverlay` is hidden from the accessibility tree (`LockAwareContent` in `App.tsx`;
  `accessibilityViewIsModal` alone only works on iOS).
- **Frozen screens**: the stack uses `freezeOnBlur`, so screens under the top one don't re-render
  until refocused. A screen whose `lockVersion` effect clears secrets (detail, editor, backup,
  import) opts out with `freezeOnBlur: false`; do the same for any new screen like that.
- **Toasts**: announced once with `announceForAccessibility` (no live region); placed under the
  current screen's header (taller on the vault list: iOS large title, Android search bar).
- **Reading vault state**: `useVaultState((s) => s.sessionLocked)` for the narrowest slice
  you need and `useVaultActions()` for actions; never `useVault()` in UI (it re-renders on
  every toast and lock). A screen about one entry selects that entry, not the whole list.
- **Keyboard**: forms use `KeyboardAvoidingView` (`behavior="padding"`, offset
  `useHeaderHeight()`) and `keyboardShouldPersistTaps="handled"`.

## Screens

- **Vault**: search field, one row of type filters plus a "Filters" chip (sort, folders, tags
  in a sheet), optional setup callout, Pinned then All items, `Fab` "New". Long-press a row for
  quick actions. Wide windows keep the sidebar and grid.
- **2FA codes** (vault list mode, `VaultModeSwitch` top-left, remembered in `uiPrefs`
  `vaultShowsCodes`): an authenticator list of every entry with 2FA (`CodesList`), pinned then by
  name, search applies. One `revealAllTotp` prompt (per "require auth on reveal"; none within 15 s
  of a device-auth unlock), codes held in component state and dropped on lock. Rows: monogram,
  name, username/account, live code with ring; tap copies (`copyTotpValue`, no second prompt),
  long-press opens quick actions. Cancelled prompt: "Codes are hidden" + "Show codes". Empty:
  "Scan QR code" / "Enter setup key"; `Fab` "Add code" opens the scanner, which lands in a new
  login named after the QR's issuer and account. A login with a 2FA key may leave the password
  empty ("code-only"; editor helper "Optional…").
- **Entry detail**: hero (monogram, name, type and folder, a lime "Pinned" chip, tags), field
  sections (tap to copy), 2FA code with countdown, websites, notes, password history,
  activity, delete at the bottom. App packages with a stored signing cert show the `VerifiedBadge`. The header pin toggles "Pinned" (top of the vault list) and
  says so in a toast. Wi-Fi entries add "Join on this phone" (when the OS supports it) and
  "Share network" (QR sheet with "Share as image").
- **Editor**: full-width Save bar at the bottom; type picker only when creating; sections Details, Websites &
  apps ("Choose an app" opens a searchable `Sheet` of installed apps; chosen apps show a
  `VerifiedBadge`, shield-checkmark + "Verified", once their signing cert is stored), Two-factor
  authentication, Organize (folder, tags), Notes.
- **Backup & restore** (route `Backup`): "Automatic backups" first (status row with switch, "Back up
  now", folder, change password; when not set up, folder step plus password + confirm with a
  warning callout and one button that sets up and runs the first backup; turning off asks "Turn
  off backups?"), then the manual export and restore sections. Settings → Data shows the status
  line under "Backup & restore".
- **Settings**: Autofill (setup checklist, options, switch to another service), Security,
  Appearance (Theme: System / Light / Dark), Clipboard, Data (backup, password health), About
  (version, "Show welcome again", "Share diagnostic report": confirm alert explaining what's in it,
  then the share sheet; the alert also offers Clear).
- **Password health** (route `PasswordHealth`): score ring, three summary tiles (Weak, Reused,
  Old; a tile with issues is a button that scrolls to its section), "Check passwords", then
  Reused, Weak, Old and Without 2FA sections.
- **Import** (Settings → Data → "Import from another app", route `Import`): intro, supported-app
  list with export hints, "Choose file"; then a preview (detected app, logins/notes/cards,
  duplicates, skipped with reasons), "Import N items" / "Wrong app? Choose source" / Cancel; then a
  success Callout plus a warning Callout to delete the unencrypted file. Parsed data is cleared on
  lock, blur and unmount. Reusable from onboarding via `navigation.navigate('Import')`.
- **Onboarding** (route `Onboarding`, `src/screens/onboarding`): new users only (not completed and empty vault; flag `onboardingCompleted` in `uiPrefs`), shown after unlock. One step per screen with a dot indicator and the lime primary pinned at the bottom: Welcome, How your data is protected, Screen lock check (warns and opens security settings when none), Bring your passwords (Import route, optional), Automatic backups (on by default, "Not now" is explicit), Autofill & passkeys (when supported, "Later"), Done. Settings → About → "Show welcome again" reruns it.
- **Lock screen**: lock glyph, "Secret Vault is locked", one Unlock button.

## Motion

- Use the tokens in `src/components/ui/motion.ts` (`motion.duration`, `motion.easing`,
  `motion.spring`, `dur()`, `useReducedMotion()`, `usePressFeedback()`, `animateNextLayout()`);
  never hard-code durations. React Native `Animated` with `useNativeDriver: true` only.
- Stack: drill-in screens (detail, editor, settings sub-screens) slide from the right; tools
  (generator, 2FA scan) rise from the bottom, Import fades up; Onboarding and the hand-off
  to the vault fade.
- Sheets: backdrop fades, panel springs up, timed exit, drag the handle/title down to dismiss.
  A locked vault removes the sheet instantly (no exit animation).
- Press feedback: buttons, rows, chips, icon buttons and the FAB scale slightly
  (`usePressFeedback(motion.press.*)`). The bigger the surface, the smaller the change: rows
  `0.985`, buttons and cards `0.98`, chips and tiles `0.96`, FAB `0.94`, icon buttons `0.9`.
  Never below 0.9, and nothing else animates on press.
- Stack transitions use `motion.duration.screen`; a glyph that swaps (pin) pops with
  `motion.springPop`.
- Toasts and the undo banner slide and fade in, leave faster. Callouts fade in.
- Lock overlay: covers instantly on lock (never fades in over content); fades out on unlock.
- Every animation is instant when `useReducedMotion()` is true.
