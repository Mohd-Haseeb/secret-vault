import Ionicons from '@expo/vector-icons/Ionicons';
import { useHeaderHeight } from '@react-navigation/elements';
import { usePreventRemove } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  View,
} from 'react-native';
import GeneratorPanel from '../components/app/GeneratorPanel';
import StrengthMeter from '../components/app/StrengthMeter';
import {
  EditorIssue,
  EditorIssueField,
  findEditorIssues,
  rankUsernames,
  TOTP_ERROR,
  usernameSuggestions,
  WEBSITE_ERROR,
} from '../components/entry/editorHelpers';
import KindPicker from '../components/entry/KindPicker';
import { isAppPackage } from '../components/entry/sites';
import AppPickerSheet from '../components/entry/AppPickerSheet';
import TokenChip from '../components/entry/TokenChip';
import VerifiedBadge from '../components/entry/VerifiedBadge';
import TotpCodeView from '../components/entry/TotpCodeView';
import FadeIn from '../components/app/FadeIn';
import IconButton from '../components/IconButton';
import { animateNextLayout, isReduceMotionEnabled, motion } from '../components/ui/motion';
import {
  Button,
  Callout,
  haptics,
  ListRow,
  Section,
  SegmentedControl,
  Sheet,
  TextField,
} from '../components/ui';
import { RootStackParamList } from '../navigation/types';
import {
  getCachedGeneratorOptions,
  loadGeneratorOptions,
  saveGeneratorOptions,
} from '../storage/generatorPrefs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getAppSigningCertHashes, type LaunchableApp } from '../../modules/vault-autofill';
import { layout, radii } from '../theme';
import { makeStyles, useTheme } from '../theming';
import { EntryField, EntryKind, PasswordOptions, SecretDraft } from '../types';
import { ENTRY_TEMPLATES, TemplateFieldSpec } from '../vault/templates';
import { VaultState } from '../vault/contract';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';
import {
  createEmptyDraft,
  generatePassword,
  normalizeLabelForComparison,
  normalizeTags,
  normalizeWebsites,
  parseTotp,
} from '../vault/vaultHelpers';

type Props = NativeStackScreenProps<RootStackParamList, 'SecretEditor'>;

const MAX_SUGGESTIONS = 8;
const MAX_USERNAME_SUGGESTIONS = 4;
type InputRef = React.ComponentRef<typeof TextInput>;
/** Room left above a field scrolled into view after a failed save. */
const SCROLL_MARGIN = 96;

// Opt out of OS / third-party autofill so other managers don't fill our own form.
const noAutofill: Pick<TextInputProps, 'autoComplete' | 'importantForAutofill'> = {
  autoComplete: 'off',
  importantForAutofill: 'no',
};

const keyboardFor = (k?: TemplateFieldSpec['keyboard']) =>
  k === 'number-pad' ? 'number-pad' : k === 'numbers-and-punctuation' ? 'numbers-and-punctuation' : 'default';

const getFieldValue = (list: EntryField[], key: string) =>
  list.find((f) => f.key === key)?.value ?? '';

const setFieldValue = (list: EntryField[], spec: TemplateFieldSpec, value: string): EntryField[] =>
  list.some((f) => f.key === spec.key)
    ? list.map((f) => (f.key === spec.key ? { ...f, value } : f))
    : [...list, { key: spec.key, label: spec.label, value }];

/** Added sites plus whatever is still typed in the "Add website" box. */
const mergeWebsites = (current: string, typed: string) =>
  Array.from(new Set([...normalizeWebsites(current), ...normalizeWebsites(typed)])).join(', ');

const mergeTags = (current: string, typed: string) =>
  normalizeTags(`${current},${typed}`).join(', ');

/**
 * What "unchanged" means for the discard prompt: an existing entry as loaded,
 * or an empty form for a new one, so a new entry prefilled from the generator or
 * a captured login still asks before being thrown away.
 */
function baselineFor(draft: SecretDraft): SecretDraft {
  return draft.id ? draft : createEmptyDraft(draft.kind);
}

type EditorIndex = {
  labels: { id: string; normalized: string }[];
  folders: string[];
  /** Most used first. */
  tagsByUse: string[];
  /** Usernames already in the vault, most used first (non-secret metadata). */
  usernamesByUse: string[];
  /** Changes only when a name, folder, tag or username changes. */
  signature: string;
};

const editorIndexCache = new WeakMap<VaultState['entries'], EditorIndex>();

function selectEditorIndex({ entries }: VaultState): EditorIndex {
  const cached = editorIndexCache.get(entries);
  if (cached) return cached;
  const labels = entries.map((e) => ({ id: e.id, normalized: normalizeLabelForComparison(e.label) }));
  const folders = Array.from(
    new Set(entries.map((e) => e.collection?.trim()).filter((c): c is string => !!c)),
  ).sort((a, b) => a.localeCompare(b));
  const counts = new Map<string, number>();
  for (const e of entries) for (const t of e.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
  const tagsByUse = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([t]) => t);
  const usernamesByUse = rankUsernames(
    entries.filter((e) => e.kind !== 'passkey').map((e) => e.username),
  ).slice(0, 20);
  const index = {
    labels,
    folders,
    tagsByUse,
    usernamesByUse,
    signature: JSON.stringify([labels, folders, tagsByUse, usernamesByUse]),
  };
  editorIndexCache.set(entries, index);
  return index;
}

const sameEditorIndex = (a: EditorIndex, b: EditorIndex) => a.signature === b.signature;

const SecretEditorScreen: React.FC<Props> = ({ navigation, route }) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const headerHeight = useHeaderHeight();
  const insets = useSafeAreaInsets();
  const { saveDraft } = useVaultActions();
  // Names, folders and tags only: "last viewed" and other metadata updates
  // don't re-render the form.
  const vaultIndex = useVaultState(selectEditorIndex, sameEditorIndex);
  const sessionLocked = useVaultState((s) => s.sessionLocked);
  const lockVersion = useVaultState((s) => s.lockVersion);
  const initialKind = route.params?.kind ?? 'login';
  const [draft, setDraft] = useState<SecretDraft>(
    () => route.params?.draft ?? createEmptyDraft(initialKind),
  );
  const [hasAttemptedSave, setHasAttemptedSave] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const isSavingRef = useRef(false);
  const [showPassword, setShowPassword] = useState(false);
  const [totpManual, setTotpManual] = useState(false);
  // While the key field is focused, keep it open even once the key parses:
  // a valid prefix (8+ base32 chars) would otherwise swap the input for the
  // code preview mid-typing and silently truncate the key.
  const [totpEditing, setTotpEditing] = useState(false);
  // Generator options are remembered between uses (src/storage/generatorPrefs).
  const [options, setOptions] = useState<PasswordOptions>(getCachedGeneratorOptions);
  const [isGeneratorVisible, setIsGeneratorVisible] = useState(false);
  const [candidate, setCandidate] = useState('');
  const [websiteInput, setWebsiteInput] = useState('');
  const [isAppPickerVisible, setIsAppPickerVisible] = useState(false);
  const [websiteError, setWebsiteError] = useState<string | null>(null);
  const [tagInput, setTagInput] = useState('');
  const [usernameFocused, setUsernameFocused] = useState(false);
  const isFirstRender = useRef(true);
  const initialDraftRef = useRef(baselineFor(draft));
  // Serialized once per baseline, not on every keystroke.
  const initialJsonRef = useRef(JSON.stringify(initialDraftRef.current));
  const [isSaved, setIsSaved] = useState(false);
  // A new, unnamed entry starts in the Name field (read once, on mount).
  const [autoFocusName] = useState(() => !draft.id && !draft.label);

  // Inputs a failed save scrolls to and focuses.
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const labelRef = useRef<InputRef>(null);
  const usernameRef = useRef<InputRef>(null);
  const secretRef = useRef<InputRef>(null);
  const websiteRef = useRef<InputRef>(null);
  const totpRef = useRef<InputRef>(null);
  const specRefs = useRef<Record<string, InputRef | null>>({});

  const pendingSaveId = route.params?.pendingSaveId;
  const scannedTotp = route.params?.scannedTotp;
  const draftParam = route.params?.draft;
  const kindParam = route.params?.kind;
  const isExisting = !!draft.id;

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    const next = draftParam ?? createEmptyDraft(kindParam ?? 'login');
    initialDraftRef.current = baselineFor(next);
    initialJsonRef.current = JSON.stringify(initialDraftRef.current);
    setIsSaved(false);
    setDraft(next);
    setHasAttemptedSave(false);
    setShowPassword(false);
    setTotpManual(false);
    setTotpEditing(false);
    setWebsiteInput('');
    setWebsiteError(null);
    setTagInput('');
  }, [draftParam, kindParam]);

  // Confirm before leaving with unsaved edits (back button, gesture, header arrow).
  // The draft is serialized only when it changes (not on website/tag keystrokes);
  // the baseline's JSON is cached in a ref.
  const draftChanged = useMemo(() => JSON.stringify(draft) !== initialJsonRef.current, [draft]);
  const isDirty = draftChanged || !!websiteInput.trim() || !!tagInput.trim();
  usePreventRemove(isDirty && !isSaved, ({ data }) => {
    Keyboard.dismiss();
    Alert.alert(
      'Discard changes?',
      isExisting ? 'Your edits to this entry will be lost.' : 'This new entry has not been saved.',
      [
        { text: 'Keep editing', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: () => navigation.dispatch(data.action) },
      ],
    );
  });

  // Leave only after the render that lifted the guard.
  useEffect(() => {
    if (isSaved) navigation.goBack();
  }, [isSaved, navigation]);

  useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidHide', () => setTotpEditing(false));
    return () => sub.remove();
  }, []);

  // A generated password must not sit in a sheet above the lock screen.
  useEffect(() => {
    setIsGeneratorVisible(false);
    setCandidate('');
    // Don't come back from a lock with the password shown in plain text.
    setShowPassword(false);
  }, [lockVersion]);

  // Load the remembered generator options (instant after the first load this session).
  useEffect(() => {
    let active = true;
    void loadGeneratorOptions().then((saved) => {
      if (active) setOptions(saved);
    });
    return () => {
      active = false;
    };
  }, []);

  // "Enter key manually" on the 2FA scanner returns with `totpManual: true`:
  // open the setup-key field directly. Cleared so it is not re-applied.
  const totpManualParam = route.params?.totpManual;
  useEffect(() => {
    if (!totpManualParam) return;
    animateNextLayout('expand');
    setTotpManual(true);
    navigation.setParams({ totpManual: undefined });
  }, [totpManualParam, navigation]);

  // Apply a QR scan result, then clear the param so it is not re-applied.
  useEffect(() => {
    if (!scannedTotp) return;
    setDraft((current) => {
      // A new entry started from "Add code" (Codes view): name it after the
      // QR code's issuer and account unless the user already typed something.
      if (current.id) return { ...current, totp: scannedTotp };
      const params = parseTotp(scannedTotp);
      return {
        ...current,
        totp: scannedTotp,
        label: current.label || params?.issuer || '',
        username: current.username || params?.account || '',
      };
    });
    setTotpManual(false);
    setTotpEditing(false);
    haptics.success();
    navigation.setParams({ scannedTotp: undefined });
  }, [scannedTotp, navigation]);

  const template = ENTRY_TEMPLATES[draft.kind] ?? ENTRY_TEMPLATES.secret;

  // Passkeys come from the sign-in sheet: only label, folder, tags and notes are editable.
  const isPasskey = draft.kind === 'passkey';

  const droppedOnKindChange = useMemo(() => {
    if (draft.kind === 'passkey') return false;
    const keys = new Set([...template.fields, ...template.secretFields].map((f) => f.key));
    return (
      draft.fields.some((f) => f.value && !keys.has(f.key)) ||
      draft.secretFields.some((f) => f.value && !keys.has(f.key)) ||
      (!template.showTotp && !!draft.totp) ||
      (!template.showUsername && !!draft.username) ||
      (!template.showWebsites && !!draft.websites)
    );
  }, [draft, template]);

  const totpParams = useMemo(
    () => (draft.totp.trim() ? parseTotp(draft.totp.trim()) : null),
    [draft.totp],
  );
  const totpInvalid = !!draft.totp.trim() && !totpParams;
  const totpError = !totpEditing && totpInvalid ? TOTP_ERROR : null;

  const normalizedLabel = normalizeLabelForComparison(draft.label);
  const duplicateLabelExists = useMemo(
    () =>
      normalizedLabel.length > 0 &&
      vaultIndex.labels.some(
        (entry) => entry.id !== draft.id && entry.normalized === normalizedLabel,
      ),
    [draft.id, vaultIndex, normalizedLabel],
  );

  const ssidMissing = draft.kind === 'wifi' && !getFieldValue(draft.fields, 'ssid').trim();
  const isOpenNetwork = draft.kind === 'wifi' && getFieldValue(draft.fields, 'security') === 'nopass';
  // A login with a valid 2FA key may skip the password: "code-only", for
  // accounts whose password is kept somewhere else.
  const passwordOptional = draft.kind === 'login' && !!totpParams;
  const needsPrimary = draft.kind !== 'passkey' && !isOpenNetwork && !passwordOptional;

  // Duplicate names show as soon as they are typed; missing values after a save attempt.
  const labelError = duplicateLabelExists
    ? 'An entry with this name already exists.'
    : hasAttemptedSave && !draft.label.trim()
      ? 'Name is required.'
      : null;
  const secretError =
    hasAttemptedSave && needsPrimary && !draft.secret.trim()
      ? `${template.primaryLabel} is required.`
      : null;
  const ssidError = hasAttemptedSave && ssidMissing ? 'Network name is required.' : null;

  const typedWebsitesInvalid =
    template.showWebsites && !!websiteInput.trim() && normalizeWebsites(websiteInput).length === 0;
  const issues = findEditorIssues({
    kind: draft.kind,
    label: draft.label,
    duplicateLabel: duplicateLabelExists,
    needsPrimary,
    primaryLabel: template.primaryLabel,
    secret: draft.secret,
    ssid: getFieldValue(draft.fields, 'ssid'),
    typedWebsiteInvalid: typedWebsitesInvalid,
    totpInvalid: template.showTotp && totpInvalid,
  });
  // A half-typed website doesn't dim Save (its error only shows on a save attempt).
  const canSave = issues.every((issue) => issue.field === 'website');

  const websiteList = useMemo(() => normalizeWebsites(draft.websites), [draft.websites]);
  const tagList = useMemo(() => normalizeTags(draft.tags), [draft.tags]);

  const folderSuggestions = useMemo(() => {
    const typed = draft.collection.trim().toLocaleLowerCase();
    return vaultIndex.folders
      .filter((c) => c.toLocaleLowerCase() !== typed && (!typed || c.toLocaleLowerCase().includes(typed)))
      .slice(0, MAX_SUGGESTIONS);
  }, [vaultIndex, draft.collection]);

  const usernameChips = useMemo(
    () =>
      template.showUsername && (usernameFocused || !draft.username.trim())
        ? usernameSuggestions(vaultIndex.usernamesByUse, draft.username, MAX_USERNAME_SUGGESTIONS)
        : [],
    [template.showUsername, usernameFocused, vaultIndex, draft.username],
  );

  const tagSuggestions = useMemo(() => {
    const typed = tagInput.trim().toLowerCase();
    return vaultIndex.tagsByUse
      .filter((t) => !tagList.includes(t) && (!typed || t.includes(typed)))
      .slice(0, MAX_SUGGESTIONS);
  }, [vaultIndex, tagList, tagInput]);

  const updateDraft = (field: keyof SecretDraft, value: string) =>
    setDraft((current) => ({ ...current, [field]: value }));

  const changeKind = (kind: EntryKind) => {
    if (kind === draft.kind) return;
    animateNextLayout('expand');
    setDraft((current) => ({ ...current, kind }));
    setShowPassword(false);
  };

  // ---- Password generator sheet ----
  const openGenerator = () => {
    Keyboard.dismiss();
    haptics.light();
    setCandidate(generatePassword(options));
    setIsGeneratorVisible(true);
  };
  const closeGenerator = () => {
    setIsGeneratorVisible(false);
    setCandidate('');
  };
  const changeOptions = (next: PasswordOptions) => {
    void saveGeneratorOptions(next);
    setOptions(next);
    setCandidate(generatePassword(next));
  };
  const applyCandidate = () => {
    updateDraft('secret', candidate);
    setShowPassword(true);
    haptics.success();
    closeGenerator();
  };

  // ---- Websites ----
  /** Records the app's current signing certificate so autofill can verify it later (best effort). */
  const rememberAppCert = async (pkg: string) => {
    const certs = await getAppSigningCertHashes(pkg);
    if (certs.length === 0) return;
    setDraft((current) =>
      // The app may have been removed again while the lookup ran.
      normalizeWebsites(current.websites).includes(pkg)
        ? { ...current, appCerts: { ...current.appCerts, [pkg]: certs } }
        : current,
    );
  };
  const pickApp = (app: LaunchableApp) => {
    haptics.selection();
    setIsAppPickerVisible(false);
    animateNextLayout('expand');
    updateDraft('websites', mergeWebsites(draft.websites, app.packageName));
    void rememberAppCert(app.packageName.toLowerCase());
  };
  const addWebsite = () => {
    if (!websiteInput.trim()) return;
    if (normalizeWebsites(websiteInput).length === 0) {
      haptics.warning();
      setWebsiteError(WEBSITE_ERROR);
      return;
    }
    haptics.selection();
    animateNextLayout('expand');
    updateDraft('websites', mergeWebsites(draft.websites, websiteInput));
    // A typed app ID that is installed gets verified too (no-op for domains / unknown apps).
    for (const site of normalizeWebsites(websiteInput)) {
      if (isAppPackage(site) && !draft.appCerts?.[site]) void rememberAppCert(site);
    }
    setWebsiteInput('');
    setWebsiteError(null);
  };
  const removeWebsite = (site: string) => {
    haptics.selection();
    animateNextLayout('expand');
    setDraft((current) => {
      const { [site]: _removed, ...appCerts } = current.appCerts ?? {};
      return {
        ...current,
        websites: websiteList.filter((s) => s !== site).join(', '),
        appCerts: Object.keys(appCerts).length > 0 ? appCerts : undefined,
      };
    });
  };

  // ---- Tags ----
  const addTags = (raw: string) => {
    if (!raw.trim()) return;
    haptics.selection();
    animateNextLayout('expand');
    updateDraft('tags', mergeTags(draft.tags, raw));
    setTagInput('');
  };
  const changeTagInput = (value: string) => {
    // A comma finishes a tag, like a chip input.
    if (value.includes(',')) {
      const parts = value.split(',');
      const rest = parts.pop() ?? '';
      addTags(parts.join(','));
      setTagInput(rest.trimStart());
      return;
    }
    setTagInput(value);
  };
  const removeTag = (tag: string) => {
    haptics.selection();
    animateNextLayout('expand');
    updateDraft('tags', tagList.filter((t) => t !== tag).join(', '));
  };

  const removeTotp = () => {
    haptics.selection();
    animateNextLayout('expand');
    updateDraft('totp', '');
    setTotpManual(false);
    setTotpEditing(false);
  };

  const inputFor = (field: EditorIssueField): InputRef | null => {
    switch (field) {
      case 'label':
        return labelRef.current;
      case 'secret':
        return secretRef.current;
      case 'ssid':
        return specRefs.current.ssid ?? null;
      case 'website':
        return websiteRef.current;
      case 'totp':
        return totpRef.current;
    }
  };

  /** Scrolls the field into view (below the header) and optionally focuses it. */
  const revealField = (field: EditorIssueField, focus: boolean) => {
    const input = inputFor(field);
    const scroll = scrollRef.current;
    const inner = scroll?.getInnerViewRef();
    if (!input) return;
    if (scroll && inner) {
      try {
        input.measureLayout(
          inner,
          (_x, y) => scroll.scrollTo({ y: Math.max(0, y - SCROLL_MARGIN), animated: !isReduceMotionEnabled() }),
          () => undefined,
        );
      } catch {
        // Measuring is best effort; focusing still brings the field up on Android.
      }
    }
    if (focus) input.focus();
  };

  /** A failed save: show the first problem and say it, not just a haptic. */
  const reportIssue = (issue: EditorIssue, wasAttempted: boolean) => {
    haptics.warning();
    // Focusing the 2FA key would hide its error (validated on blur), so only scroll to it.
    revealField(issue.field, issue.field !== 'totp');
    // Android reads newly shown errors through their live region; announce
    // there only when the message was already on screen (no change to read).
    const alreadyShown =
      wasAttempted || (issue.field === 'label' && duplicateLabelExists) || issue.field === 'website';
    if (Platform.OS === 'ios' || alreadyShown) {
      AccessibilityInfo.announceForAccessibility(issue.message);
    }
  };

  const handleSave = async () => {
    // A ref, not state: two quick taps land before a re-render.
    if (isSavingRef.current) return;
    const wasAttempted = hasAttemptedSave;
    setHasAttemptedSave(true);
    // Validate the key even if its field still has focus (header Save does not blur it).
    setTotpEditing(false);

    if (typedWebsitesInvalid) setWebsiteError(WEBSITE_ERROR);
    if (issues.length > 0) {
      reportIssue(issues[0], wasAttempted);
      return;
    }

    // Keep only what the chosen template defines.
    const fieldKeys = new Set(template.fields.map((f) => f.key));
    const secretKeys = new Set(template.secretFields.map((f) => f.key));
    const toSave: SecretDraft = {
      ...draft,
      username: template.showUsername ? draft.username : '',
      websites: template.showWebsites ? mergeWebsites(draft.websites, websiteInput) : '',
      tags: mergeTags(draft.tags, tagInput),
      totp: template.showTotp ? draft.totp.trim() : '',
      fields: draft.fields.filter((f) => fieldKeys.has(f.key) && f.value.trim()),
      secretFields: draft.secretFields.filter((f) => secretKeys.has(f.key) && f.value.trim()),
    };

    isSavingRef.current = true;
    setIsSaving(true);
    try {
      const didSave = await saveDraft(toSave, pendingSaveId ? { pendingSaveId } : undefined);
      if (!didSave) return;
      haptics.success();
      Keyboard.dismiss();
      setIsSaved(true);
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  // Header: title follows the chosen type. Save lives in the bottom bar (thumb zone).
  const saveRef = useRef(handleSave);
  saveRef.current = handleSave;
  const title = isExisting ? 'Edit' : `New ${template.title}`;
  useLayoutEffect(() => {
    navigation.setOptions({
      title,
    });
  }, [navigation, title]);

  const renderSpecField = (spec: TemplateFieldSpec, secure: boolean) => {
    const list = secure ? draft.secretFields : draft.fields;
    const value = getFieldValue(list, spec.key);
    const update = (v: string) =>
      setDraft((c) =>
        secure
          ? { ...c, secretFields: setFieldValue(c.secretFields, spec, v) }
          : { ...c, fields: setFieldValue(c.fields, spec, v) },
      );

    if (spec.options) {
      const current = value || spec.options[0].value;
      return (
        <View key={spec.key} style={styles.optionField}>
          <Text style={styles.fieldLabel}>{spec.label}</Text>
          <SegmentedControl
            options={spec.options}
            value={current}
            onChange={update}
            accessibilityLabel={spec.label}
          />
        </View>
      );
    }

    return (
      <TextField
        key={spec.key}
        ref={(node: InputRef | null) => {
          specRefs.current[spec.key] = node;
        }}
        label={spec.label}
        error={spec.key === 'ssid' && draft.kind === 'wifi' ? ssidError : null}
        placeholder={spec.placeholder ?? (secure ? 'Optional' : undefined)}
        value={value}
        onChangeText={update}
        secureToggle={secure}
        mono={secure}
        keyboardType={keyboardFor(spec.keyboard)}
        // Only the cardholder's name is capitalised: network names (SSIDs), key
        // IDs and the like are case-sensitive.
        autoCapitalize={spec.key === 'holder' ? 'words' : 'none'}
        autoCorrect={false}
        spellCheck={false}
        accessibilityLabel={spec.label}
        {...noAutofill}
      />
    );
  };

  // Name's "next" key moves to the first field below it.
  const nextAfterName: (() => InputRef | null) | null = isPasskey
    ? null
    : template.showUsername
      ? () => usernameRef.current
      : draft.kind !== 'card' && template.fields[0] && !template.fields[0].options
        ? () => specRefs.current[template.fields[0].key] ?? null
        : () => secretRef.current;

  const primaryField = template.primaryMultiline ? (
    <TextField
      ref={secretRef}
      label={template.primaryLabel}
      error={secretError}
      placeholder="Write your note"
      value={draft.secret}
      onChangeText={(value) => updateDraft('secret', value)}
      multiline
      autoCapitalize="sentences"
      accessibilityLabel={template.primaryLabel}
      {...noAutofill}
    />
  ) : (
    <View style={styles.primaryBlock}>
      <TextField
        ref={secretRef}
        label={template.primaryLabel}
        error={secretError}
        helper={
          isOpenNetwork
            ? 'Not needed for open networks.'
            : passwordOptional
              ? 'Optional. Leave it empty to keep only the 2FA code here.'
              : undefined
        }
        placeholder={template.primaryLabel}
        value={draft.secret}
        onChangeText={(value) => updateDraft('secret', value)}
        secureTextEntry={!showPassword}
        // Android drops custom fonts on masked inputs; mono only when visible.
        mono={showPassword}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        keyboardType={draft.kind === 'card' ? 'number-pad' : 'default'}
        accessibilityLabel={template.primaryLabel}
        trailing={
          <>
            <IconButton
              name={showPassword ? 'eye-off-outline' : 'eye-outline'}
              label={showPassword ? `Hide ${template.primaryLabel}` : `Show ${template.primaryLabel}`}
              color={colors.textMuted}
              onPress={() => setShowPassword((v) => !v)}
            />
            {template.primaryIsPassword ? (
              <IconButton
                name="dice-outline"
                label="Generate password"
                color={colors.accent}
                onPress={openGenerator}
              />
            ) : null}
          </>
        }
        {...noAutofill}
      />
      {template.primaryIsPassword ? <StrengthMeter password={draft.secret} /> : null}
    </View>
  );

  const renderTotpSection = () => {
    if (!template.showTotp) return null;
    if (totpParams && !totpEditing) {
      return (
        <Section
          title="Two-factor authentication"
          footer="Codes are generated on this device, even offline."
        >
          <View style={styles.totpPreview}>
            <Text style={styles.totpIssuer} numberOfLines={1}>
              {totpParams.issuer || 'Authenticator code'}
              {totpParams.account ? (
                <Text style={styles.totpAccount}> · {totpParams.account}</Text>
              ) : null}
            </Text>
            <TotpCodeView params={totpParams} compact />
          </View>
          <ListRow
            icon="trash-outline"
            title="Remove 2FA"
            destructive
            chevron={false}
            onPress={removeTotp}
            accessibilityLabel="Remove 2FA"
          />
        </Section>
      );
    }
    if (totpManual || draft.totp) {
      return (
        <Section title="Two-factor authentication" plain>
          <TextField
            ref={totpRef}
            label="Setup key"
            error={totpError}
            helper="Paste the key or otpauth:// link from the site’s 2FA setup page (often under “Can’t scan?”)."
            placeholder="e.g. JBSW Y3DP EHPK 3PXP"
            value={draft.totp}
            onChangeText={(value) => updateDraft('totp', value)}
            onFocus={() => setTotpEditing(true)}
            onBlur={() => setTotpEditing(false)}
            onSubmitEditing={() => setTotpEditing(false)}
            autoFocus={totpManual && !draft.totp}
            mono
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            returnKeyType="done"
            accessibilityLabel="2FA setup key"
            {...noAutofill}
          />
          <Button
            title="Cancel"
            variant="tertiary"
            onPress={removeTotp}
            accessibilityLabel="Cancel adding 2FA"
            style={styles.cancelTotp}
          />
        </Section>
      );
    }
    return (
      <Section
        title="Two-factor authentication"
        footer="Keep the 2FA code next to the password so signing in is one step."
      >
        <ListRow
          icon="qr-code-outline"
          title="Scan QR code"
          onPress={() => navigation.navigate('TotpScan')}
          accessibilityLabel="Scan QR code"
        />
        <ListRow
          icon="keypad-outline"
          title="Enter setup key"
          onPress={() => {
            animateNextLayout('expand');
            setTotpManual(true);
          }}
          accessibilityLabel="Enter setup key"
        />
      </Section>
    );
  };

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      // Android draws edge-to-edge, so the window no longer resizes for the
      // keyboard: pad on both platforms or the lower fields end up behind it.
      behavior="padding"
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView
        ref={scrollRef}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.scrollContent}
      >
        {!isExisting ? (
          <View style={styles.kindPicker}>
            <KindPicker value={draft.kind} onChange={changeKind} />
          </View>
        ) : null}

        {isExisting && droppedOnKindChange ? (
          <Callout
            tone="warning"
            title="Some details will be removed"
            body={`A few details from the previous type do not exist in ${template.title} and will be removed when you save.`}
            style={styles.callout}
          />
        ) : null}

        <Section
          title="Details"
          plain
          headerAccessory={
            isExisting ? (
              <View style={styles.kindTag}>
                <Ionicons
                  name={template.icon as React.ComponentProps<typeof Ionicons>['name']}
                  size={14}
                  color={colors.textMuted}
                />
                <Text style={styles.kindTagText}>{template.title}</Text>
              </View>
            ) : undefined
          }
        >
          <View style={styles.fields}>
            <TextField
              ref={labelRef}
              label="Name"
              error={labelError}
              placeholder="e.g. GitHub"
              value={draft.label}
              onChangeText={(value) => updateDraft('label', value)}
              autoFocus={autoFocusName}
              returnKeyType={nextAfterName ? 'next' : 'done'}
              submitBehavior={nextAfterName ? 'submit' : 'blurAndSubmit'}
              onSubmitEditing={() => nextAfterName?.()?.focus()}
              accessibilityLabel="Name"
              {...noAutofill}
            />

            {template.showUsername ? (
              <View style={styles.tokenField}>
                <TextField
                  ref={usernameRef}
                  label="Username or email"
                  placeholder="Optional"
                  value={draft.username}
                  onChangeText={(value) => updateDraft('username', value)}
                  onFocus={() => setUsernameFocused(true)}
                  onBlur={() => setUsernameFocused(false)}
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  keyboardType="email-address"
                  returnKeyType="next"
                  submitBehavior="submit"
                  onSubmitEditing={() => secretRef.current?.focus()}
                  accessibilityLabel="Username or email"
                  {...noAutofill}
                />
                {usernameChips.length > 0 ? (
                  <View style={styles.chipRow}>
                    {usernameChips.map((name) => (
                      <TokenChip
                        key={name}
                        variant="suggestion"
                        label={name}
                        accessibilityLabel={`Use username ${name}`}
                        onPress={() => {
                          haptics.selection();
                          updateDraft('username', name);
                        }}
                      />
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}

            {draft.kind === 'card' ? primaryField : null}
            {template.fields.map((spec) => renderSpecField(spec, false))}
            {draft.kind === 'card' || isPasskey ? null : primaryField}
            {template.secretFields.map((spec) => renderSpecField(spec, true))}
          </View>
        </Section>

        {template.showWebsites ? (
          <Section title="Websites & apps">
            {websiteList.map((site) => {
              const app = isAppPackage(site);
              return (
                <ListRow
                  key={site}
                  icon={app ? 'phone-portrait-outline' : 'globe-outline'}
                  iconColor={colors.info}
                  title={site}
                  subtitle={app ? 'Android app' : undefined}
                  trailing={
                    <View style={styles.siteTrailing}>
                      {app && draft.appCerts?.[site] ? <VerifiedBadge /> : null}
                      <IconButton
                        name="close-circle-outline"
                        label={`Remove ${site}`}
                        color={colors.textMuted}
                        onPress={() => removeWebsite(site)}
                      />
                    </View>
                  }
                />
              );
            })}
            <View key="add-website" style={styles.inlineField}>
              <TextField
                ref={websiteRef}
                placeholder="Add website or app"
                error={websiteError}
                helper="Used for autofill, e.g. github.com or com.instagram.android"
                value={websiteInput}
                onChangeText={(value) => {
                  setWebsiteInput(value);
                  if (websiteError) setWebsiteError(null);
                }}
                onSubmitEditing={addWebsite}
                submitBehavior="submit"
                returnKeyType="done"
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                accessibilityLabel="Add website or app"
                trailing={
                  <IconButton
                    name="add-circle"
                    label="Add website"
                    color={websiteInput.trim() ? colors.accent : colors.textFaint}
                    onPress={addWebsite}
                    disabled={!websiteInput.trim()}
                  />
                }
                {...noAutofill}
              />
              {Platform.OS === 'android' ? (
                <View style={styles.chooseApp}>
                  <Button
                    title="Choose an app"
                    icon="apps-outline"
                    variant="secondary"
                    onPress={() => {
                      Keyboard.dismiss();
                      setIsAppPickerVisible(true);
                    }}
                    fullWidth
                    accessibilityLabel="Choose an app"
                  />
                </View>
              ) : null}
            </View>
          </Section>
        ) : null}

        {renderTotpSection()}

        <Section title="Organize" plain>
          <View style={styles.fields}>
            <View style={styles.tokenField}>
              <TextField
                label="Folder"
                placeholder="None"
                value={draft.collection}
                onChangeText={(value) => updateDraft('collection', value)}
                accessibilityLabel="Folder"
                {...noAutofill}
              />
              {folderSuggestions.length > 0 ? (
                <View style={styles.chipRow}>
                  {folderSuggestions.map((folder) => (
                    <TokenChip
                      key={folder}
                      variant="suggestion"
                      label={folder}
                      accessibilityLabel={`Use folder ${folder}`}
                      onPress={() => {
                        haptics.selection();
                        updateDraft('collection', folder);
                      }}
                    />
                  ))}
                </View>
              ) : null}
            </View>

            <View style={styles.tokenField}>
              <TextField
                label="Tags"
                placeholder={tagList.length ? 'Add another tag' : 'Add a tag, e.g. work'}
                helper="Press Enter or type a comma to add a tag."
                value={tagInput}
                onChangeText={changeTagInput}
                onSubmitEditing={() => addTags(tagInput)}
                submitBehavior="submit"
                returnKeyType="done"
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel="Tags"
                trailing={
                  <IconButton
                    name="add-circle"
                    label="Add tag"
                    color={tagInput.trim() ? colors.accent : colors.textFaint}
                    onPress={() => addTags(tagInput)}
                    disabled={!tagInput.trim()}
                  />
                }
                {...noAutofill}
              />
              {tagList.length > 0 ? (
                <View style={styles.chipRow}>
                  {tagList.map((tag) => (
                    <TokenChip
                      key={tag}
                      variant="token"
                      label={`#${tag}`}
                      accessibilityLabel={`Remove tag ${tag}`}
                      onPress={() => removeTag(tag)}
                    />
                  ))}
                </View>
              ) : null}
              {tagSuggestions.length > 0 ? (
                <View style={styles.chipRow}>
                  {tagSuggestions.map((tag) => (
                    <TokenChip
                      key={tag}
                      variant="suggestion"
                      label={tag}
                      accessibilityLabel={`Add tag ${tag}`}
                      onPress={() => addTags(tag)}
                    />
                  ))}
                </View>
              ) : null}
            </View>
          </View>
        </Section>

        <Section title="Notes" plain>
          <TextField
            placeholder="Add a note (optional)"
            value={draft.notes}
            onChangeText={(value) => updateDraft('notes', value)}
            multiline
            accessibilityLabel="Notes"
            {...noAutofill}
          />
        </Section>
      </ScrollView>

      {/* Bottom action bar: rides above the keyboard (KeyboardAvoidingView padding). */}
      <View style={[styles.saveBar, { paddingBottom: Math.max(insets.bottom, 12) }]}>
        <Button
          title={isSaving ? 'Saving…' : 'Save'}
          icon="checkmark"
          size="lg"
          fullWidth
          loading={isSaving}
          onPress={() => void saveRef.current()}
          accessibilityHint={canSave ? undefined : 'Shows what still needs to be filled in'}
          style={!canSave && !isSaving ? styles.saveDim : undefined}
        />
      </View>

      <AppPickerSheet
        visible={isAppPickerVisible && !sessionLocked}
        onClose={() => setIsAppPickerVisible(false)}
        onPick={pickApp}
      />

      <Sheet
        visible={isGeneratorVisible && !sessionLocked}
        onClose={closeGenerator}
        title="Generate password"
        footer={
          <Button
            title="Use password"
            icon="checkmark"
            onPress={applyCandidate}
            fullWidth
            size="lg"
          />
        }
      >
        <View style={styles.candidateBox}>
          <FadeIn key={candidate} style={styles.candidateFade} duration={motion.duration.short}>
            <Text style={styles.candidate} selectable accessibilityLabel={`Generated password ${candidate}`}>
              {candidate}
            </Text>
          </FadeIn>
          <IconButton
            name="refresh"
            label="Generate another"
            onPress={() => {
              haptics.light();
              setCandidate(generatePassword(options));
            }}
          />
        </View>
        <View style={styles.sheetStrength}>
          <StrengthMeter password={candidate} />
        </View>
        <GeneratorPanel options={options} onChange={changeOptions} />
      </Sheet>
    </KeyboardAvoidingView>
  );
};

export default SecretEditorScreen;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  saveBar: {
    paddingHorizontal: layout.gutter,
    paddingTop: 10,
    backgroundColor: colors.background,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
  },
  saveDim: { opacity: 0.6 },
  screen: { flex: 1 },
  scrollContent: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: layout.gutter,
    paddingBottom: 32,
  },
  kindPicker: { marginBottom: layout.sectionGap - 8, marginHorizontal: -layout.gutter, paddingLeft: layout.gutter },
  callout: { marginBottom: layout.sectionGap },
  kindTag: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  kindTagText: { ...textStyles.labelSmall },
  fields: { gap: 16 },
  fieldLabel: { ...textStyles.footnote, fontWeight: '600', color: colors.textSoft, paddingHorizontal: 4 },
  optionField: { gap: 6 },
  primaryBlock: { gap: 10 },
  inlineField: { padding: 12 },
  chooseApp: { marginTop: 8 },
  siteTrailing: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  tokenField: { gap: 10 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  totpPreview: { paddingHorizontal: layout.gutter, paddingVertical: 14, gap: 6 },
  totpIssuer: { ...textStyles.body, fontWeight: '600' },
  totpAccount: { ...textStyles.subhead },
  cancelTotp: { alignSelf: 'flex-start', marginTop: 8, paddingHorizontal: 4 },
  candidateBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 64,
    paddingLeft: 16,
    paddingRight: 4,
    borderRadius: radii.md,
    backgroundColor: colors.codeBg,
    borderWidth: 1,
    borderColor: colors.codeBorder,
  },
  candidateFade: { flex: 1 },
  candidate: { ...textStyles.mono, flex: 1, paddingVertical: 12 },
  sheetStrength: { marginTop: 12, marginBottom: 16 },
}));
