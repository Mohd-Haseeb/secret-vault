import Ionicons from '@expo/vector-icons/Ionicons';
import { useHeaderHeight } from '@react-navigation/elements';
import { usePreventRemove } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getAppSigningCertHashes, type LaunchableApp } from '../../modules/vault-autofill';
import StrengthMeter from '../components/app/StrengthMeter';
import AppPickerSheet from '../components/entry/AppPickerSheet';
import CustomFieldsEditor from '../components/entry/CustomFieldsEditor';
import EditorRecoveryCodes from '../components/entry/EditorRecoveryCodes';
import EditorOrganizeSection from '../components/entry/EditorOrganizeSection';
import EditorTotpSection from '../components/entry/EditorTotpSection';
import EditorWebsitesSection from '../components/entry/EditorWebsitesSection';
import {
  ALL_TEMPLATE_FIELD_KEYS,
  ALL_TEMPLATE_SECRET_KEYS,
  EditorIssue,
  EditorIssueField,
  findEditorIssues,
  isCustomOrTemplateField,
  noAutofill,
  rankUsernames,
  TOTP_ERROR,
  usernameSuggestions,
  WEBSITE_ERROR,
} from '../components/entry/editorHelpers';
import KindPicker from '../components/entry/KindPicker';
import PasswordGeneratorSheet from '../components/entry/PasswordGeneratorSheet';
import { isAppPackage } from '../components/entry/sites';
import TokenChip from '../components/entry/TokenChip';
import IconButton from '../components/IconButton';
import {
  Button,
  Callout,
  haptics,
  Section,
  SegmentedControl,
  TextField,
  useConfirm,
} from '../components/ui';
import { animateNextLayout, isReduceMotionEnabled } from '../components/ui/motion';
import { RootStackParamList } from '../navigation/types';
import {
  GeneratorMode,
  getCachedGeneratorOptions,
  getCachedPassphrasePrefs,
  loadGeneratorOptions,
  loadPassphrasePrefs,
  saveGeneratorOptions,
  savePassphrasePrefs,
} from '../storage/generatorPrefs';
import { layout } from '../theme';
import { makeStyles, useTheme } from '../theming';
import { EntryField, EntryKind, PasswordOptions, SecretDraft } from '../types';
import { VaultState } from '../vault/contract';
import { formatIsoDay, parseIsoDay } from '../vault/expiry';
import { generatePassphrase, PassphraseOptions } from '../vault/passphrase';
import { RECOVERY_CODES_KEY, RECOVERY_CODES_LABEL } from '../vault/recoveryCodes';
import { ENTRY_TEMPLATES, TemplateFieldSpec } from '../vault/templates';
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

const MONO_FIELD_KEYS = new Set(['publicKey', 'fingerprint', 'routing', 'keyId']);

/** Typing eight digits is enough for a date: "20310405" becomes "2031-04-05". */
const dashDate = (value: string) => value.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');

const dateHint = (value: string) => {
  if (parseIsoDay(value)) return formatIsoDay(value);
  return value.length >= 8 ? 'Use YYYY-MM-DD to show it as a date. It’s saved as typed.' : undefined;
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

function baselineFor(draft: SecretDraft): SecretDraft {
  return draft.id ? draft : createEmptyDraft(draft.kind);
}

type EditorIndex = {
  labels: { id: string; normalized: string }[];
  folders: string[];
  tagsByUse: string[];
  usernamesByUse: string[];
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
  const { saveDraft, showStatusMessage } = useVaultActions();
  const vaultIndex = useVaultState(selectEditorIndex, sameEditorIndex);
  const sessionLocked = useVaultState((s) => s.sessionLocked);
  const confirm = useConfirm();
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
  const [totpEditing, setTotpEditing] = useState(false);
  const [options, setOptions] = useState<PasswordOptions>(getCachedGeneratorOptions);
  const [isGeneratorVisible, setIsGeneratorVisible] = useState(false);
  const [candidate, setCandidate] = useState('');
  const [genMode, setGenMode] = useState<GeneratorMode>(() => getCachedPassphrasePrefs().mode);
  const [phraseOptions, setPhraseOptions] = useState<PassphraseOptions>(() => getCachedPassphrasePrefs().passphrase);
  const makeCandidate = (m: GeneratorMode, pw: PasswordOptions, ph: PassphraseOptions) =>
    m === 'passphrase' ? generatePassphrase(ph) : generatePassword(pw);
  const [websiteInput, setWebsiteInput] = useState('');
  const [isAppPickerVisible, setIsAppPickerVisible] = useState(false);
  const [websiteError, setWebsiteError] = useState<string | null>(null);
  const [tagInput, setTagInput] = useState('');
  const [usernameFocused, setUsernameFocused] = useState(false);
  const isFirstRender = useRef(true);
  const initialDraftRef = useRef(baselineFor(draft));
  const initialJsonRef = useRef(JSON.stringify(initialDraftRef.current));
  const [isSaved, setIsSaved] = useState(false);
  const [autoFocusName] = useState(() => !draft.id && !draft.label);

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

  const draftChanged = useMemo(() => JSON.stringify(draft) !== initialJsonRef.current, [draft]);
  const isDirty = draftChanged || !!websiteInput.trim() || !!tagInput.trim();
  usePreventRemove(isDirty && !isSaved, ({ data }) => {
    Keyboard.dismiss();
    confirm({
      title: 'Discard changes?',
      message: isExisting ? 'Your edits to this entry will be lost.' : 'This new entry has not been saved.',
      cancelText: 'Keep editing',
      confirmText: 'Discard',
      destructive: true,
      onConfirm: () => navigation.dispatch(data.action),
    });
  });

  useEffect(() => {
    if (isSaved) navigation.goBack();
  }, [isSaved, navigation]);

  useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidHide', () => setTotpEditing(false));
    return () => sub.remove();
  }, []);

  useEffect(() => {
    setIsGeneratorVisible(false);
    setCandidate('');
    setShowPassword(false);
  }, [lockVersion]);

  // SECURITY: on lock, drop everything typed or prefilled from state and route params,
  // then close the editor once the user unlocks.
  const [closedByLock, setClosedByLock] = useState(false);
  const lockSeen = useRef(lockVersion);
  useEffect(() => {
    if (lockSeen.current === lockVersion) return;
    lockSeen.current = lockVersion;
    const blank = createEmptyDraft(kindParam ?? initialKind);
    initialDraftRef.current = baselineFor(blank);
    initialJsonRef.current = JSON.stringify(initialDraftRef.current);
    setDraft(blank);
    setWebsiteInput('');
    setTagInput('');
    setTotpManual(false);
    setTotpEditing(false);
    setClosedByLock(true);
    navigation.setParams({ draft: undefined, scannedTotp: undefined });
  }, [lockVersion, kindParam, initialKind, navigation]);
  useEffect(() => {
    if (!closedByLock || sessionLocked) return;
    showStatusMessage({ tone: 'info', text: 'Editing was closed when the vault locked.' });
    setIsSaved(true);
  }, [closedByLock, sessionLocked, showStatusMessage]);

  useEffect(() => {
    let active = true;
    void loadGeneratorOptions().then((saved) => {
      if (active) setOptions(saved);
    });
    void loadPassphrasePrefs().then((saved) => {
      if (!active) return;
      setGenMode(saved.mode);
      setPhraseOptions(saved.passphrase);
    });
    return () => {
      active = false;
    };
  }, []);

  const totpManualParam = route.params?.totpManual;
  useEffect(() => {
    if (!totpManualParam) return;
    animateNextLayout('expand');
    setTotpManual(true);
    navigation.setParams({ totpManual: undefined });
  }, [totpManualParam, navigation]);

  useEffect(() => {
    if (!scannedTotp) return;
    setDraft((current) => {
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
  const isPasskey = draft.kind === 'passkey';
  const templateFieldKeys = useMemo(() => new Set(template.fields.map((f) => f.key)), [template]);
  const templateSecretKeys = useMemo(
    () =>
      new Set([
        ...template.secretFields.map((f) => f.key),
        ...(template.kind === 'login' ? [RECOVERY_CODES_KEY] : []),
      ]),
    [template],
  );

  const droppedOnKindChange = useMemo(() => {
    if (draft.kind === 'passkey') return false;
    return (
      draft.fields.some(
        (f) => f.value && ALL_TEMPLATE_FIELD_KEYS.has(f.key) && !templateFieldKeys.has(f.key),
      ) ||
      draft.secretFields.some(
        (f) => f.value && ALL_TEMPLATE_SECRET_KEYS.has(f.key) && !templateSecretKeys.has(f.key),
      ) ||
      (!template.showTotp && !!draft.totp) ||
      (!template.showUsername && !!draft.username) ||
      (!template.showWebsites && !!draft.websites)
    );
  }, [draft, template, templateFieldKeys, templateSecretKeys]);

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
  const passwordOptional = draft.kind === 'login' && !!totpParams;
  const needsPrimary = draft.kind !== 'passkey' && !isOpenNetwork && !passwordOptional;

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
    const nextBase = createEmptyDraft(kind);
    setDraft((current) => {
      const customFields = current.fields.filter(
        (f) => f.key.startsWith('custom_') || !ALL_TEMPLATE_FIELD_KEYS.has(f.key),
      );
      const customSecretFields = current.secretFields.filter(
        (f) => f.key.startsWith('custom_secret_') || !ALL_TEMPLATE_SECRET_KEYS.has(f.key),
      );
      const seededFields = nextBase.fields.map((spec) => {
        const existing = current.fields.find((f) => f.key === spec.key);
        return existing && existing.value ? { ...spec, value: existing.value } : spec;
      });
      const seededSecretFields = nextBase.secretFields.map((spec) => {
        const existing = current.secretFields.find((f) => f.key === spec.key);
        return existing && existing.value ? { ...spec, value: existing.value } : spec;
      });
      return {
        ...current,
        kind,
        fields: [...seededFields, ...customFields],
        // Kept while switching types, so going back to Login doesn't lose them; a save as
        // another type leaves them out.
        secretFields: [
          ...seededSecretFields,
          ...customSecretFields,
          ...current.secretFields.filter((f) => f.key === RECOVERY_CODES_KEY),
        ],
      };
    });
    setShowPassword(false);
  };

  // ---- Password generator sheet ----
  const openGenerator = () => {
    Keyboard.dismiss();
    haptics.light();
    setCandidate(makeCandidate(genMode, options, phraseOptions));
    setIsGeneratorVisible(true);
  };
  const closeGenerator = () => {
    setIsGeneratorVisible(false);
    setCandidate('');
  };
  const changeOptions = (next: PasswordOptions) => {
    void saveGeneratorOptions(next);
    setOptions(next);
    setCandidate(makeCandidate(genMode, next, phraseOptions));
  };
  const changePhraseOptions = (next: PassphraseOptions) => {
    void savePassphrasePrefs({ mode: genMode, passphrase: next });
    setPhraseOptions(next);
    setCandidate(makeCandidate(genMode, options, next));
  };
  const changeGenMode = (next: GeneratorMode) => {
    if (next === genMode) return;
    void savePassphrasePrefs({ mode: next, passphrase: phraseOptions });
    setGenMode(next);
    setCandidate(makeCandidate(next, options, phraseOptions));
  };
  const applyCandidate = () => {
    updateDraft('secret', candidate);
    setShowPassword(true);
    haptics.success();
    closeGenerator();
  };

  // ---- Websites ----
  const rememberAppCert = async (pkg: string) => {
    const certs = await getAppSigningCertHashes(pkg);
    if (certs.length === 0) return;
    setDraft((current) =>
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

  const setRecoveryCodes = (value: string) =>
    setDraft((current) => ({
      ...current,
      secretFields: value
        ? setFieldValue(
            current.secretFields,
            { key: RECOVERY_CODES_KEY, label: RECOVERY_CODES_LABEL },
            value,
          )
        : current.secretFields.filter((f) => f.key !== RECOVERY_CODES_KEY),
    }));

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

  const reportIssue = (issue: EditorIssue, wasAttempted: boolean) => {
    haptics.warning();
    revealField(issue.field, issue.field !== 'totp');
    const alreadyShown =
      wasAttempted || (issue.field === 'label' && duplicateLabelExists) || issue.field === 'website';
    if (Platform.OS === 'ios' || alreadyShown) {
      AccessibilityInfo.announceForAccessibility(issue.message);
    }
  };

  const handleSave = async () => {
    if (isSavingRef.current) return;
    const wasAttempted = hasAttemptedSave;
    setHasAttemptedSave(true);
    setTotpEditing(false);

    if (typedWebsitesInvalid) setWebsiteError(WEBSITE_ERROR);
    if (issues.length > 0) {
      reportIssue(issues[0], wasAttempted);
      return;
    }

    const toSave: SecretDraft = {
      ...draft,
      username: template.showUsername ? draft.username : '',
      websites: template.showWebsites ? mergeWebsites(draft.websites, websiteInput) : '',
      tags: mergeTags(draft.tags, tagInput),
      totp: template.showTotp ? draft.totp.trim() : '',
      fields: draft.fields
        .filter(
          (f) =>
            isCustomOrTemplateField(f.key, templateFieldKeys, ALL_TEMPLATE_FIELD_KEYS) &&
            f.value.trim().length > 0,
        )
        .map((f) =>
          templateFieldKeys.has(f.key)
            ? f
            : { ...f, label: f.label.trim() || 'Custom field', value: f.value.trim() },
        ),
      secretFields: draft.secretFields
        .filter(
          (f) =>
            isCustomOrTemplateField(f.key, templateSecretKeys, ALL_TEMPLATE_SECRET_KEYS) &&
            f.value.trim().length > 0,
        )
        .map((f) =>
          templateSecretKeys.has(f.key)
            ? f
            : { ...f, label: f.label.trim() || 'Hidden field', value: f.value.trim() },
        ),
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

  const saveRef = useRef(handleSave);
  saveRef.current = handleSave;
  const title = isExisting ? 'Edit' : `New ${template.title}`;
  useLayoutEffect(() => {
    navigation.setOptions({ title });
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

    const isDate = draft.kind === 'identity' && (spec.key === 'issued' || spec.key === 'expiry');

    if (spec.options) {
      // An ID saved without a type shows none, rather than claiming "Passport".
      const current = value || (spec.key === 'docType' ? '' : spec.options[0].value);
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
        helper={isDate ? dateHint(value) : undefined}
        value={value}
        onChangeText={isDate ? (v: string) => update(dashDate(v)) : update}
        secureToggle={secure}
        mono={secure || MONO_FIELD_KEYS.has(spec.key)}
        // Android has no digits-and-dash keyboard; the dashes are added for the user.
        keyboardType={isDate && Platform.OS === 'android' ? 'number-pad' : keyboardFor(spec.keyboard)}
        autoCapitalize={
          spec.key === 'holder' || spec.key === 'bankName' || spec.key === 'issuer' ? 'words' : 'none'
        }
        autoCorrect={false}
        spellCheck={false}
        accessibilityLabel={spec.label}
        {...noAutofill}
      />
    );
  };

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
      placeholder={draft.kind === 'sshKey' ? 'Paste private key' : 'Write your note'}
      value={draft.secret}
      onChangeText={(value) => updateDraft('secret', value)}
      multiline
      mono={draft.kind === 'sshKey'}
      autoCapitalize={draft.kind === 'note' ? 'sentences' : 'none'}
      autoCorrect={false}
      spellCheck={false}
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

  return (
    <KeyboardAvoidingView
      style={styles.screen}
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
          <EditorWebsitesSection
            websiteRef={websiteRef}
            websiteList={websiteList}
            appCerts={draft.appCerts}
            websiteInput={websiteInput}
            websiteError={websiteError}
            onChangeWebsiteInput={(value) => {
              setWebsiteInput(value);
              if (websiteError) setWebsiteError(null);
            }}
            onAddWebsite={addWebsite}
            onRemoveWebsite={removeWebsite}
            onOpenAppPicker={() => setIsAppPickerVisible(true)}
          />
        ) : null}

        {template.showTotp ? (
          <EditorTotpSection
            totpRef={totpRef}
            totpValue={draft.totp}
            totpParams={totpParams}
            totpError={totpError}
            totpManual={totpManual}
            totpEditing={totpEditing}
            onChangeTotp={(value) => updateDraft('totp', value)}
            onSetTotpEditing={setTotpEditing}
            onRemoveTotp={removeTotp}
            onScanQr={() => navigation.navigate('TotpScan')}
            onStartManual={() => setTotpManual(true)}
          />
        ) : null}

        {draft.kind === 'login' ? (
          <EditorRecoveryCodes
            value={getFieldValue(draft.secretFields, RECOVERY_CODES_KEY)}
            onChange={setRecoveryCodes}
          />
        ) : null}

        {!isPasskey ? (
          <CustomFieldsEditor
            fields={draft.fields}
            secretFields={draft.secretFields}
            templateFieldKeys={templateFieldKeys}
            templateSecretKeys={templateSecretKeys}
            onChangeFields={(fields) => setDraft((current) => ({ ...current, fields }))}
            onChangeSecretFields={(secretFields) => setDraft((current) => ({ ...current, secretFields }))}
            lockVersion={lockVersion}
          />
        ) : null}

        <EditorOrganizeSection
          collection={draft.collection}
          onChangeCollection={(value) => updateDraft('collection', value)}
          folderSuggestions={folderSuggestions}
          tagInput={tagInput}
          tagList={tagList}
          tagSuggestions={tagSuggestions}
          onChangeTagInput={changeTagInput}
          onAddTags={addTags}
          onRemoveTag={removeTag}
        />

        <Section title="Notes" plain>
          <TextField
            placeholder="Add a note (optional)"
            value={draft.notes}
            onChangeText={(value) => updateDraft('notes', value)}
            multiline
            autoCorrect={false}
            accessibilityLabel="Notes"
            {...noAutofill}
          />
        </Section>
      </ScrollView>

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

      <PasswordGeneratorSheet
        visible={isGeneratorVisible && !sessionLocked}
        onClose={closeGenerator}
        genMode={genMode}
        onChangeGenMode={changeGenMode}
        candidate={candidate}
        onRegenerate={() => setCandidate(makeCandidate(genMode, options, phraseOptions))}
        options={options}
        onChangeOptions={changeOptions}
        phraseOptions={phraseOptions}
        onChangePhraseOptions={changePhraseOptions}
        onApply={applyCandidate}
      />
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
  tokenField: { gap: 10 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
}));
