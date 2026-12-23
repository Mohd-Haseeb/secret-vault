import Ionicons from '@expo/vector-icons/Ionicons';
import { useIsFocused } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { canAddWifiNetwork } from '../../modules/vault-autofill';
import FadeIn from '../components/app/FadeIn';
import AttachmentsSection from '../components/entry/AttachmentsSection';
import FieldRow from '../components/entry/FieldRow';
import { PasswordHistoryEmpty, PasswordHistoryRow } from '../components/entry/PasswordHistoryList';
import QrCodeView from '../components/entry/QrCodeView';
import RecoveryCodeRow from '../components/entry/RecoveryCodeRow';
import { isAppPackage } from '../components/entry/sites';
import { TotpCodeDisplay, useTotp } from '../components/entry/TotpCodeView';
import { totpSpokenLabel } from '../components/entry/totpWindow';
import VerifiedBadge from '../components/entry/VerifiedBadge';
import IconButton from '../components/IconButton';
import Monogram from '../components/Monogram';
import { Button, Fab, haptics, ListRow, Section, Sheet, useConfirm } from '../components/ui';
import { animateNextLayout, motion } from '../components/ui/motion';
import { RootStackParamList } from '../navigation/types';
import { layout, radii } from '../theme';
import { makeStyles, useTheme } from '../theming';
import { EntryKind, PasswordHistoryItem, SecretBundle, TotpParams } from '../types';
import { entryExpiryMs, formatIsoDay } from '../vault/expiry';
import {
  parseRecoveryCodes,
  RECOVERY_CODES_KEY,
  RECOVERY_CODES_LABEL,
  serializeRecoveryCodes,
} from '../vault/recoveryCodes';
import { recoveryReveals } from '../vault/recoveryReveals';
import { ENTRY_TEMPLATES, resolveEntryKind } from '../vault/templates';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';
import {
  buildWifiQrPayload,
  formatAbsoluteDate,
  wifiDetails,
  formatCardNumber,
  formatRelativeTime,
  parseTotp,
} from '../vault/vaultHelpers';

type Props = NativeStackScreenProps<RootStackParamList, 'SecretDetail'>;

const PRIMARY_KEY = '__primary';

/** Fires a success haptic when a vault copy action reports success (it shows the toast itself). */
async function copied(action: Promise<boolean>): Promise<boolean> {
  const ok = await action;
  if (ok) haptics.success();
  return ok;
}

/**
 * The entry's kind as a noun in labels ("Delete Wi-Fi network", not "Delete
 * wi-fi"); spoken labels use it too so they match the visible text.
 */
const KIND_NOUN: Record<EntryKind, string> = {
  login: 'login',
  card: 'card',
  wifi: 'Wi-Fi network',
  apiKey: 'API key',
  sshKey: 'SSH key',
  bank: 'bank account',
  identity: 'ID document',
  note: 'note',
  secret: 'secret',
  passkey: 'passkey',
};

const MONO_FIELD_KEYS = new Set(['publicKey', 'fingerprint', 'routing', 'keyId']);

/** iOS can't present the share sheet until the QR sheet's modal has gone. */
const IOS_SHEET_DISMISS_MS = 350;

/** Where the shared image can go, in the platform's own words. */
const NEARBY_SHARE = Platform.OS === 'ios' ? 'AirDrop' : 'Quick Share';

type RevealedTotpRowProps = {
  params: TotpParams;
  onCopy: () => Promise<boolean | undefined>;
  onHide: () => void;
  disabled: boolean;
};

/**
 * The revealed 2FA code. Ticks on its own, so only this row re-renders each
 * second, and the row's spoken label carries the digits (a fixed "2FA code"
 * label would hide them from screen readers).
 */
const RevealedTotpRow: React.FC<RevealedTotpRowProps> = ({ params, onCopy, onHide, disabled }) => {
  const totp = useTotp(params);
  return (
    <FieldRow
      label="2FA code"
      pressLabel={`2FA code ${totpSpokenLabel(totp.code, totp.secondsRemaining)}`}
      onToggleReveal={onHide}
      revealed
      onCopy={onCopy}
      copyLabel="Copy 2FA code"
      disabled={disabled}
    >
      <TotpCodeDisplay {...totp} accessible={false} />
    </FieldRow>
  );
};

const SecretDetailScreen: React.FC<Props> = ({ navigation, route }) => {
  const { colors, textStyles } = useTheme();
  const styles = useStyles();
  const isFocused = useIsFocused();
  const confirm = useConfirm();
  const { joinWifiNetwork, shareWifiQrImage, revealSecretBundle, revealTotp, copySecret, copyUsername, copyField, copySecretField, copyTotpCode, loadPasswordHistory, copyHistoryValue, loadDraftForEditing, deleteSecret, togglePinned, markEntryReviewed, showStatusMessage, copyText, setRecoveryCodeUsed } = useVaultActions();
  const lockVersion = useVaultState((s) => s.lockVersion);
  const sessionLocked = useVaultState((s) => s.sessionLocked);
  const [bundle, setBundle] = useState<SecretBundle | null>(null);
  const [totpParams, setTotpParams] = useState<TotpParams | null>(null);
  const [history, setHistory] = useState<PasswordHistoryItem[] | null>(null);
  const [isHistoryLoading, setIsHistoryLoading] = useState(false);
  const [isShareVisible, setIsShareVisible] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  // Per-field visibility. Keys: PRIMARY_KEY or a secret field key. Values live in `bundle`.
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const hasLeftRef = useRef(false);

  const secretID = route.params.secretID;
  // Only this entry: other entries changing (e.g. "last viewed") don't re-render the screen.
  const entry = useVaultState((s) => s.entries.find((item) => item.id === secretID));

  const clearRevealed = () => {
    setBundle(null);
    setShown({});
    setTotpParams(null);
    setHistory(null);
    setIsShareVisible(false);
  };

  // Results of a reveal that started before a lock must not land after it.
  const lockVersionRef = useRef(lockVersion);
  lockVersionRef.current = lockVersion;
  const busyRef = useRef(false);

  // Layout effect: revealed values are gone before the first paint after a lock or an
  // edit (also lets this screen be frozen on blur later without a stale frame).
  useLayoutEffect(() => {
    clearRevealed();
  }, [lockVersion, entry?.updatedAt]);

  // Never leave a revealed value in state after leaving the screen.
  const mountedRef = useRef(true);
  const shareDelayRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      mountedRef.current = false;
      if (shareDelayRef.current) clearTimeout(shareDelayRef.current);
      clearRevealed();
    },
    [],
  );

  // Revealed values and the Wi-Fi QR must not stay on screen (or in state) when another
  // screen (the editor, a deep link) covers this one. Results of a reveal that finishes
  // after that are dropped too.
  const isFocusedRef = useRef(isFocused);
  isFocusedRef.current = isFocused;
  useEffect(() => {
    if (!isFocused) clearRevealed();
  }, [isFocused]);

  // Opening an autofill-saved login counts as reviewing it: drop its "New" marker.
  const needsReview = entry?.needsReview === true;
  useEffect(() => {
    if (needsReview && isFocused) void markEntryReviewed(secretID);
  }, [needsReview, isFocused, markEntryReviewed, secretID]);

  const leave = () => {
    if (hasLeftRef.current) return;
    hasLeftRef.current = true;
    navigation.goBack();
  };

  // While the codes are on screen (revealed behind auth), marking one doesn't prompt again.
  const codesShown = !!bundle && !!shown[RECOVERY_CODES_KEY];
  useLayoutEffect(() => {
    if (!codesShown) return;
    recoveryReveals.grant(secretID);
    return () => recoveryReveals.revoke(secretID);
  }, [codesShown, secretID]);

  const missing = !entry;
  useEffect(() => {
    if (missing) {
      if (hasLeftRef.current) return;
      hasLeftRef.current = true;
      navigation.goBack();
    }
  }, [missing, navigation]);

  const kind = entry ? resolveEntryKind(entry) : 'secret';
  const template = ENTRY_TEMPLATES[kind];

  const wifi = useMemo(() => (entry && kind === 'wifi' ? wifiDetails(entry) : null), [entry, kind]);
  const wifiPayload = useMemo(
    () => (wifi && bundle ? buildWifiQrPayload({ ...wifi, password: bundle.secret }) : null),
    [wifi, bundle],
  );
  // Android can't add WEP networks from apps (WifiNetworkSuggestion has no WEP).
  const canJoinWifi =
    !!wifi && canAddWifiNetwork() && !(Platform.OS === 'android' && wifi.security === 'WEP');

  // Header actions call the latest handlers through a ref, so the header only
  // re-renders when what it shows (pinned / busy) changes.
  const headerActions = useRef({ edit: () => {}, pin: () => {} });
  const pinned = !!entry?.pinned;
  // togglePinned resolves asynchronously; animate the hero's chip row in the very
  // commit that shows the new value (render-phase, same pattern as VaultListScreen).
  const lastPinned = useRef(pinned);
  if (lastPinned.current !== pinned) {
    lastPinned.current = pinned;
    animateNextLayout('list');
  }
  useLayoutEffect(() => {
    navigation.setOptions({
      // The hero shows the name; a second "Secret" title adds nothing.
      title: '',
      headerRight: missing
        ? undefined
        : () => (
            <View style={styles.headerActions}>
              <IconButton
                name={pinned ? 'pin' : 'pin-outline'}
                label={pinned ? 'Unpin from top of vault' : 'Pin to top of vault'}
                color={pinned ? colors.accent : colors.textSoft}
                onPress={() => headerActions.current.pin()}
                disabled={isBusy}
              />
            </View>
          ),
    });
  }, [navigation, pinned, isBusy, missing]);

  // Long-press → "Show Wi-Fi QR" on the vault list opens this screen with `showWifiQr`.
  // Cleared first so it isn't re-applied; revealing still asks for auth per settings.
  const showWifiQrParam = route.params.showWifiQr === true;
  const handleShareRef = useRef<() => Promise<void>>(async () => undefined);
  useEffect(() => {
    if (!showWifiQrParam || !entry || !isFocused || sessionLocked) return;
    navigation.setParams({ showWifiQr: undefined });
    if (kind === 'wifi') void handleShareRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showWifiQrParam, entry?.id, isFocused, sessionLocked]);

  if (!entry) {
    return null;
  }

  /** Runs one action at a time; a second tap while one runs is ignored (no double prompts). */
  const runBusy = async <T,>(work: () => Promise<T>): Promise<T | undefined> => {
    if (busyRef.current) return undefined;
    busyRef.current = true;
    setIsBusy(true);
    try {
      return await work();
    } finally {
      busyRef.current = false;
      setIsBusy(false);
    }
  };

  const loadBundle = async (): Promise<SecretBundle | null> => {
    if (bundle) return bundle;
    const version = lockVersionRef.current;
    const loaded = await revealSecretBundle(entry.id);
    if (version !== lockVersionRef.current || !isFocusedRef.current) return null;
    setBundle(loaded);
    if (loaded?.totp) {
      const parsed = parseTotp(loaded.totp);
      if (parsed) setTotpParams(parsed);
    }
    return loaded;
  };

  // Toggle one field. The first reveal loads the whole bundle behind one auth
  // prompt; later toggles just show/hide already-loaded values. Hiding the last
  // visible field drops the bundle so nothing lingers in memory.
  const toggleField = async (key: string) => {
    if (shown[key]) {
      const next = { ...shown, [key]: false };
      setShown(next);
      if (!Object.values(next).some(Boolean)) setBundle(null);
      return;
    }
    if (bundle) {
      haptics.light();
      setShown({ ...shown, [key]: true });
      return;
    }
    const loaded = await runBusy(loadBundle);
    if (loaded) {
      haptics.light();
      setShown((prev) => ({ ...prev, [key]: true }));
    }
  };

  const handleCopyPrimary = () => runBusy(() => copied(copySecret(entry.id)));
  const handleCopyField = (key: string) => runBusy(() => copied(copySecretField(entry.id, key)));
  const handleCopyUsername = () => copied(copyUsername(entry.id));
  const handleCopyTotp = () => runBusy(() => copied(copyTotpCode(entry.id)));

  const handleShowTotp = async () => {
    if (totpParams) {
      animateNextLayout('expand');
      setTotpParams(null);
      return;
    }
    const version = lockVersionRef.current;
    const params = await runBusy(() => revealTotp(entry.id));
    if (version !== lockVersionRef.current || !isFocusedRef.current) return;
    if (params) haptics.light();
    animateNextLayout('expand');
    setTotpParams(params ?? null);
  };

  const handleShare = async () => {
    const loaded = await runBusy(loadBundle);
    if (loaded) {
      haptics.light();
      setIsShareVisible(true);
    }
  };

  handleShareRef.current = handleShare;

  const handleJoin = async () => {
    const joined = await runBusy(() => joinWifiNetwork(entry.id));
    if (joined) haptics.success();
  };

  const handleShareImage = async () => {
    if (!wifi || !wifiPayload) return;
    const payload = wifiPayload;
    if (Platform.OS === 'ios') {
      closeShare();
      await new Promise<void>((resolve) => {
        shareDelayRef.current = setTimeout(resolve, IOS_SHEET_DISMISS_MS);
      });
      // Left the screen (or locked) while the sheet was closing: don't open the share sheet.
      if (!mountedRef.current || !isFocusedRef.current) return;
    }
    await runBusy(() => shareWifiQrImage(wifi.ssid, payload));
  };

  const closeShare = () => {
    setIsShareVisible(false);
    // The bundle was loaded only for the QR: drop it unless a field is shown.
    if (!Object.values(shown).some(Boolean)) setBundle(null);
  };

  const handleHistory = async () => {
    if (history) {
      animateNextLayout('expand');
      setHistory(null);
      return;
    }
    setIsHistoryLoading(true);
    const version = lockVersionRef.current;
    try {
      const loaded = await loadPasswordHistory(entry.id);
      if (version === lockVersionRef.current && isFocusedRef.current) {
        animateNextLayout('expand');
        setHistory(loaded);
      }
    } finally {
      setIsHistoryLoading(false);
    }
  };

  const handleEdit = async () => {
    const draft = await runBusy(() => loadDraftForEditing(entry));
    if (!draft) return;
    navigation.navigate('SecretEditor', { draft });
  };

  const handleDeleteConfirm = async () => {
    const didDelete = await runBusy(() => deleteSecret(entry.id));
    if (didDelete) {
      haptics.warning();
      leave();
    }
  };

  const confirmDelete = () => {
    confirm({
      // Short title: Android shows alert titles on one line.
      title: 'Delete this entry?',
      // Generic on purpose: a native dialog can outlive a lock, so it never names the entry.
      message: 'It will be moved to Recently deleted for 30 days.',
      confirmText: 'Delete',
      destructive: true,
      onConfirm: () => void handleDeleteConfirm(),
    });
  };

  const handlePinnedToggle = async () => {
    const ok = await runBusy(() => togglePinned(entry));
    if (ok) haptics.selection();
  };

  headerActions.current = {
    edit: () => void handleEdit(),
    pin: () => void handlePinnedToggle(),
  };

  const copyHistoryItem = (index: number) => void copied(copyHistoryValue(entry.id, index));

  const copyRecoveryCode = (code: string) => void copied(copyText(code, 'Recovery code'));

  const markRecoveryCode = (index: number, used: boolean) =>
    void runBusy(async () => {
      const version = lockVersionRef.current;
      if (!(await setRecoveryCodeUsed(entry.id, index, used))) return;
      if (version !== lockVersionRef.current) return;
      haptics.selection();
      setBundle(
        (current) =>
          current && {
            ...current,
            secretFields: current.secretFields.map((field) => {
              if (field.key !== RECOVERY_CODES_KEY) return field;
              const codes = parseRecoveryCodes(field.value);
              if (codes[index]) codes[index] = { ...codes[index], used };
              return { ...field, value: serializeRecoveryCodes(codes) };
            }),
          },
      );
    });

  // Opening a website deliberately does NOT call noteLeavingApp(): the user is
  // leaving the app for a browser while this entry is on screen, which is the
  // case the lock timeout exists for. With "Immediately" the vault locks on
  // return, same as switching apps any other way.
  const openSite = (site: string) => {
    Linking.openURL(`https://${site}`).catch(() =>
      showStatusMessage({ tone: 'error', text: 'Couldn’t open that website.' }),
    );
  };

  const websites = entry.websites ?? [];
  const primaryRevealed = !!bundle && !!shown[PRIMARY_KEY];
  const secretKeys = entry.secretFieldKeys ?? [];
  const extraBundleKeys = (bundle?.secretFields ?? [])
    .filter((f) => f.value && !secretKeys.includes(f.key))
    .map((f) => f.key);
  // A login's recovery codes get their own list instead of one hidden-field row.
  const hasRecoveryCodes = kind === 'login' && secretKeys.includes(RECOVERY_CODES_KEY);
  const allSecretKeys = [...secretKeys, ...extraBundleKeys].filter(
    (key) => !(kind === 'login' && key === RECOVERY_CODES_KEY),
  );
  const recoveryCodes = codesShown
    ? parseRecoveryCodes(bundle?.secretFields.find((f) => f.key === RECOVERY_CODES_KEY)?.value)
    : [];
  const codesLeft = `${recoveryCodes.filter((c) => !c.used).length} of ${recoveryCodes.length} left`;
  const secretLabel = (key: string) =>
    template.secretFields.find((f) => f.key === key)?.label ??
    bundle?.secretFields.find((f) => f.key === key)?.label ??
    'Hidden field';
  const optionLabel = (key: string, value: string) =>
    template.fields.find((f) => f.key === key)?.options?.find((o) => o.value === value)?.label ??
    value;
  const templateFieldKeys = new Set(template.fields.map((f) => f.key));
  const templateSecretKeys = new Set(template.secretFields.map((f) => f.key));
  const visibleFields = (entry.fields ?? []).filter((f) => f.value);
  const templateVisibleFields = visibleFields.filter((f) => templateFieldKeys.has(f.key));
  const customVisibleFields = visibleFields.filter((f) => !templateFieldKeys.has(f.key));
  const templateSecretKeyList = allSecretKeys.filter((k) => templateSecretKeys.has(k));
  const customSecretKeyList = allSecretKeys.filter((k) => !templateSecretKeys.has(k));
  const isWifi = kind === 'wifi';
  const isCard = kind === 'card';
  const isPasskey = kind === 'passkey';
  const passkeyApp = entry.fields?.find((f) => f.key === 'appPackage')?.value;
  const passkeySite =
    entry.fields?.find((f) => f.key === 'rpName')?.value ||
    entry.fields?.find((f) => f.key === 'rpId')?.value ||
    passkeyApp ||
    entry.label;
  const passkeyUser =
    entry.fields?.find((f) => f.key === 'userDisplayName')?.value ||
    entry.fields?.find((f) => f.key === 'userName')?.value ||
    entry.username;
  const ssid = entry.fields?.find((f) => f.key === 'ssid')?.value ?? '';
  const historyCount = entry.historyCount ?? 0;
  // "Passport" says more than "ID document"; "Other" doesn't.
  const docType = entry.fields?.find((f) => f.key === 'docType')?.value;
  const kindTitle =
    kind === 'identity' && docType && docType !== 'other'
      ? optionLabel('docType', docType)
      : template.title;
  const subtitle = [kindTitle, entry.collection].filter(Boolean).join(' · ');
  const expiryMs = kind === 'identity' ? entryExpiryMs(entry) : null;
  const fieldText = (key: string, value: string) => {
    if (kind !== 'identity' || (key !== 'issued' && key !== 'expiry')) return optionLabel(key, value);
    const date = formatIsoDay(value);
    return key === 'expiry' && expiryMs !== null && expiryMs < Date.now()
      ? `${date} · Expired`
      : date;
  };

  const activity: [string, string][] = (
    [
      ['Created', formatAbsoluteDate(entry.createdAt)],
      ['Updated', formatAbsoluteDate(entry.updatedAt)],
      [
        template.primaryIsPassword ? 'Password changed' : `${template.primaryLabel} changed`,
        !isPasskey && entry.passwordChangedAt && entry.passwordChangedAt !== entry.createdAt
          ? formatAbsoluteDate(entry.passwordChangedAt)
          : '',
      ],
      ['Last viewed', entry.lastViewedAt ? formatRelativeTime(entry.lastViewedAt) : ''],
      ['Last copied', entry.lastCopiedAt ? formatRelativeTime(entry.lastCopiedAt) : ''],
      [
        isPasskey ? 'Last used' : 'Last autofilled',
        entry.lastAutofilledAt ? formatRelativeTime(entry.lastAutofilledAt) : '',
      ],
    ] as [string, string][]
  ).filter(([, value]) => !!value);

  const primaryRow = (
    <FieldRow
      key="primary"
      label={template.primaryLabel}
      value={isCard && bundle ? formatCardNumber(bundle.secret) : bundle?.secret}
      masked={!primaryRevealed}
      revealed={primaryRevealed}
      mono={kind === 'sshKey'}
      multiline={template.primaryMultiline}
      onToggleReveal={() => void toggleField(PRIMARY_KEY)}
      onCopy={handleCopyPrimary}
      copyLabel={`Copy ${template.primaryLabel.toLowerCase()}`}
      disabled={isBusy}
    />
  );

  const fieldRows = templateVisibleFields.map((f) => {
    // Option fields (e.g. Wi-Fi security) are labels, not values worth copying.
    const copyable = !template.fields.find((t) => t.key === f.key)?.options;
    return (
      <FieldRow
        key={`field-${f.key}`}
        label={f.label}
        value={fieldText(f.key, f.value)}
        mono={MONO_FIELD_KEYS.has(f.key)}
        onCopy={copyable ? () => copied(copyField(entry.id, f.key)) : undefined}
      />
    );
  });

  const renderSecretFieldRow = (key: string, keyPrefix: string) => {
    const value = bundle?.secretFields.find((f) => f.key === key)?.value;
    const fieldRevealed = !!bundle && !!shown[key];
    const label = secretLabel(key);
    return (
      <FieldRow
        key={`${keyPrefix}-${key}`}
        label={label}
        value={value}
        masked={!fieldRevealed}
        revealed={fieldRevealed}
        onToggleReveal={() => void toggleField(key)}
        onCopy={() => handleCopyField(key)}
        copyLabel={`Copy ${label.toLowerCase()}`}
        disabled={isBusy}
      />
    );
  };

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <View style={styles.hero}>
          <Monogram label={entry.label} size={64} />
          <View style={styles.heroCopy}>
            <Text style={textStyles.title} accessibilityRole="header" selectable>
              {entry.label}
            </Text>
            <View style={styles.subtitleRow}>
              <Ionicons
                name={template.icon as React.ComponentProps<typeof Ionicons>['name']}
                size={14}
                color={colors.textMuted}
              />
              <Text style={styles.subtitle} numberOfLines={1}>
                {subtitle}
              </Text>
            </View>
            {entry.tags.length > 0 || pinned ? (
              <View style={styles.tagRow}>
                {pinned ? (
                  <FadeIn pop duration={motion.duration.short}>
                    <View style={[styles.tagChip, styles.pinnedChip]} accessibilityLabel="Pinned to top of vault">
                      <Ionicons name="pin" size={12} color={colors.accent} />
                      <Text style={styles.pinnedText}>Pinned</Text>
                    </View>
                  </FadeIn>
                ) : null}
                {entry.tags.map((tag) => (
                  <View key={tag} style={styles.tagChip}>
                    <Text style={styles.tagText}>#{tag}</Text>
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        </View>

        {isPasskey ? (
          <Section
            title="Passkey"
            footer={`Signs you in to ${passkeySite} without a password. ${
              Platform.OS === 'ios' ? '' : "Works through Android's sign-in sheet. "
            }The private key stays on this device and in your encrypted backups; it can't be shown or copied.`}
          >
            <ListRow
              icon={passkeyApp ? 'phone-portrait-outline' : 'globe-outline'}
              iconColor={colors.info}
              title={passkeySite}
              subtitle={passkeyApp ? 'Android app' : 'Website'}
            />
            {passkeyUser ? (
              <ListRow icon="person-outline" title={passkeyUser} subtitle="Account" />
            ) : null}
          </Section>
        ) : (
        <Section separatorInset={layout.gutter}>
          {template.showUsername && entry.username ? (
            <FieldRow
              key="username"
              label="Username"
              value={entry.username}
              onCopy={handleCopyUsername}
              copyLabel="Copy username"
            />
          ) : null}

          {isCard ? primaryRow : null}
          {fieldRows}
          {/* A code-only login has no password; its 2FA code row follows. */}
          {isCard || entry.codeOnly ? null : primaryRow}

          {templateSecretKeyList.map((key) => renderSecretFieldRow(key, 'secret'))}

          {entry.hasTotp ? (
            totpParams ? (
              <RevealedTotpRow
                key="totp"
                params={totpParams}
                onCopy={handleCopyTotp}
                onHide={() => void handleShowTotp()}
                disabled={isBusy}
              />
            ) : (
              <FieldRow
                key="totp"
                label="2FA code"
                onPress={() => void handleShowTotp()}
                pressLabel="Show 2FA code"
                onToggleReveal={() => void handleShowTotp()}
                revealed={false}
                onCopy={handleCopyTotp}
                copyLabel="Copy 2FA code"
                disabled={isBusy}
              >
                <Text style={styles.showCode}>Show code</Text>
              </FieldRow>
            )
          ) : null}
        </Section>
        )}

        {!isPasskey && (customVisibleFields.length > 0 || customSecretKeyList.length > 0) ? (
          <Section title="Custom fields" separatorInset={layout.gutter}>
            {customVisibleFields.map((f) => (
              <FieldRow
                key={`custom-${f.key}`}
                label={f.label || 'Custom field'}
                value={f.value}
                onCopy={() => copied(copyField(entry.id, f.key))}
              />
            ))}
            {customSecretKeyList.map((key) => renderSecretFieldRow(key, 'custom-secret'))}
          </Section>
        ) : null}

        {hasRecoveryCodes ? (
          <Section
            title={RECOVERY_CODES_LABEL}
            footer={codesShown ? 'Tap a code to copy it. Mark it once you’ve used it.' : undefined}
          >
            <ListRow
              key="toggle"
              icon="ticket-outline"
              title={codesShown ? codesLeft : 'Show recovery codes'}
              onPress={() => void toggleField(RECOVERY_CODES_KEY)}
              chevron={false}
              disabled={isBusy}
              trailing={
                <Ionicons
                  name={codesShown ? 'eye-off-outline' : 'eye-outline'}
                  size={20}
                  color={colors.textMuted}
                />
              }
              accessibilityLabel={
                codesShown ? `Hide recovery codes, ${codesLeft}` : 'Show recovery codes'
              }
            />
            {recoveryCodes.map((item, index) => (
              <RecoveryCodeRow
                key={`code-${item.code}`}
                index={index}
                code={item.code}
                used={item.used}
                onCopy={copyRecoveryCode}
                onToggle={markRecoveryCode}
                disabled={isBusy}
              />
            ))}
          </Section>
        ) : null}

        {isWifi ? (
          <Section>
            {canJoinWifi ? (
              <ListRow
                icon="wifi-outline"
                title="Join on this phone"
                subtitle="Save this network to your Wi-Fi settings"
                onPress={() => void handleJoin()}
                disabled={isBusy}
                accessibilityLabel="Join on this phone"
              />
            ) : null}
            <ListRow
              icon="qr-code-outline"
              title="Share network"
              subtitle={`Show a QR code, or send it with ${NEARBY_SHARE}`}
              onPress={() => void handleShare()}
              disabled={isBusy}
              accessibilityLabel="Share network"
            />
          </Section>
        ) : null}

        {websites.length > 0 ? (
          <Section title="Websites & apps">
            {websites.map((site) => {
              const app = isAppPackage(site);
              return app ? (
                <ListRow
                  key={site}
                  icon="phone-portrait-outline"
                  iconColor={colors.info}
                  title={site}
                  subtitle="Android app"
                  trailing={entry.appCerts?.[site] ? <VerifiedBadge /> : undefined}
                />
              ) : (
                <ListRow
                  key={site}
                  icon="globe-outline"
                  iconColor={colors.info}
                  title={site}
                  onPress={() => openSite(site)}
                  chevron={false}
                  trailing={<Ionicons name="open-outline" size={20} color={colors.textMuted} />}
                  accessibilityLabel={`Open ${site}`}
                  accessibilityHint="Opens the website in your browser"
                />
              );
            })}
          </Section>
        ) : null}

        {entry.notes ? (
          <Section title="Notes" plain>
            <Text style={styles.notes} selectable>
              {entry.notes}
            </Text>
          </Section>
        ) : null}

        {isPasskey ? null : (
          <AttachmentsSection entryId={entry.id} files={entry.attachments} focused={isFocused} />
        )}

        {historyCount > 0 ? (
          <Section>
            <ListRow
              icon="time-outline"
              iconColor={colors.textMuted}
              title={`Password history (${historyCount})`}
              subtitle={history ? undefined : 'Previous values, newest first'}
              onPress={() => void handleHistory()}
              loading={isHistoryLoading}
              chevron={false}
              trailing={
                <Ionicons
                  name={history ? 'chevron-up' : 'chevron-down'}
                  size={18}
                  color={colors.textFaint}
                />
              }
              accessibilityLabel={`Password history, ${historyCount} items, ${history ? 'expanded' : 'collapsed'}`}
            />
            {/* Each old value is its own tile (M3 segmented group, no separators). */}
            {history
              ? history.length > 0
                ? history.map((item, index) => (
                    <PasswordHistoryRow
                      key={`history-${item.replacedAt}-${index}`}
                      item={item}
                      index={index}
                      onCopy={copyHistoryItem}
                    />
                  ))
                : <PasswordHistoryEmpty key="history-empty" />
              : null}
          </Section>
        ) : null}

        <Section title="Activity" separatorInset={layout.gutter}>
          {activity.map(([label, value]) => (
            <ListRow key={label} title={label} value={value} />
          ))}
        </Section>

        <Section>
          <ListRow
            icon="trash-outline"
            title={`Delete ${KIND_NOUN[kind]}`}
            destructive
            onPress={confirmDelete}
            chevron={false}
            disabled={isBusy}
            accessibilityLabel={`Delete ${KIND_NOUN[kind]}`}
          />
        </Section>
      </ScrollView>

      <Sheet
        visible={isShareVisible && isFocused && !sessionLocked && !!wifiPayload}
        onClose={closeShare}
        title="Scan to join"
        subtitle={ssid}
        footer={
          <>
            <Button
              title="Share as image"
              icon="share-outline"
              onPress={() => void handleShareImage()}
              loading={isBusy}
              size="lg"
              fullWidth
              accessibilityHint={`Opens the share sheet for ${NEARBY_SHARE} or a message`}
            />
            <Button title="Done" variant="secondary" onPress={closeShare} fullWidth />
          </>
        }
      >
        <View style={styles.qrBox}>
          {wifiPayload ? (
            <QrCodeView value={wifiPayload} size={240} accessibilityLabel="Wi-Fi QR code" />
          ) : null}
          <Text style={styles.qrHint}>
            Point the other phone’s camera at this code to join without typing the password.
            Or share it as an image: anyone who gets the image can join this network.
          </Text>
        </View>
      </Sheet>
      {/* Thumb-zone primary action (M3 extended FAB) instead of a top-right header button. */}
      <Fab
        label="Edit"
        icon="create-outline"
        accessibilityLabel={`Edit ${KIND_NOUN[kind]}`}
        onPress={() => {
          if (!isBusy) headerActions.current.edit();
        }}
      />
    </View>
  );
};

export default SecretDetailScreen;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  screen: { flex: 1 },
  scrollContent: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: layout.gutter,
    paddingBottom: 120,
  },
  headerActions: { flexDirection: 'row', alignItems: 'center' },
  hero: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginBottom: layout.sectionGap,
  },
  heroCopy: { flex: 1, minWidth: 0, gap: 4 },
  subtitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  subtitle: { ...textStyles.subhead, flexShrink: 1 },
  tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  pinnedChip: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  pinnedText: { ...textStyles.labelSmall, color: colors.accent },
  tagChip: {
    backgroundColor: colors.surfaceRaised,
    borderRadius: radii.pill,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  tagText: { ...textStyles.labelSmall },
  showCode: { ...textStyles.body, fontWeight: '600', color: colors.accent },
  notes: { ...textStyles.body, color: colors.textSoft },
  qrBox: { alignItems: 'center', gap: 16, paddingVertical: 8 },
  qrHint: { ...textStyles.footnote, textAlign: 'center' },
}));
