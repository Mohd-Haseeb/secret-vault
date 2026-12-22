import Ionicons from '@expo/vector-icons/Ionicons';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityActionEvent,
  ActivityIndicator,
  Animated,
  FlatList,
  Platform,
  Pressable,
  StyleProp,
  Text,
  View,
  ViewStyle,
} from 'react-native';
import { RootStackParamList } from '../../navigation/types';
import { tile } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { SecretSummary, TotpParams } from '../../types';
import { useVaultActions, useVaultState } from '../../vault/VaultProvider';
import { generateTotp } from '../../vault/totp';
import { TotpCodeDisplay, TotpState } from '../entry/TotpCodeView';
import { totpSpokenLabel, totpWindow } from '../entry/totpWindow';
import Monogram from '../Monogram';
import { Button, EmptyState, haptics } from '../ui';
import { motion, usePressFeedback } from '../ui/motion';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type RowProps = {
  entry: SecretSummary;
  /** Null until revealed (e.g. an entry added after the view opened). */
  params: TotpParams | null;
  /** Shared clock (epoch ms) for every revealed row, ticked once a second by the list. */
  now: number;
  isFirst: boolean;
  isLast: boolean;
  onCopy: (id: string, params: TotpParams) => void;
  onReveal: (id: string) => Promise<void> | void;
  onOpen: (id: string) => void;
  onLongPress: (id: string) => void;
};

/** Subtitle: the username, else the account or issuer from the QR code. */
function codeSubtitle(entry: SecretSummary, params: TotpParams | null): string {
  return entry.username || params?.account || params?.issuer || '2FA code';
}

const CodeRowInner: React.FC<RowProps & { totp: TotpState | null }> = ({
  entry,
  params,
  isFirst,
  isLast,
  onCopy,
  onReveal,
  onOpen,
  onLongPress,
  totp,
}) => {
  const { colors, textStyles } = useTheme();
  const styles = useStyles();
  const spoken = totp ? totpSpokenLabel(totp.code, totp.secondsRemaining) : null;
  const { scale, pressed, handlers } = usePressFeedback(motion.press.row);
  const subtitle = codeSubtitle(entry, params);
  const onPress = () => {
    if (params) onCopy(entry.id, params);
    else void onReveal(entry.id);
  };
  const onAccessibilityAction = (e: AccessibilityActionEvent) => {
    if (e.nativeEvent.actionName === 'open') onOpen(entry.id);
    if (e.nativeEvent.actionName === 'longpress') onLongPress(entry.id);
  };
  return (
    <AnimatedPressable
      {...handlers}
      onPress={onPress}
      onLongPress={() => onLongPress(entry.id)}
      delayLongPress={350}
      accessibilityRole="button"
      accessibilityLabel={[entry.label, subtitle, spoken ? `2FA code ${spoken}` : 'code hidden']
        .filter(Boolean)
        .join(', ')}
      accessibilityHint={params ? 'Copies the code. Long press for more.' : 'Shows the code.'}
      accessibilityActions={[
        { name: 'open', label: 'Open entry' },
        { name: 'longpress', label: 'Quick actions' },
      ]}
      onAccessibilityAction={onAccessibilityAction}
      android_ripple={{ color: colors.ripple }}
      style={[
        styles.row,
        isFirst && styles.top,
        isLast && styles.bottom,
        pressed && styles.pressed,
        { transform: [{ scale }] },
      ]}
    >
      <Monogram label={entry.label} size={40} />
      <View style={styles.body}>
        <View style={styles.titleLine}>
          <Text style={styles.title} numberOfLines={1}>
            {entry.label}
          </Text>
          {entry.pinned ? <Ionicons name="pin" size={14} color={colors.accent} /> : null}
        </View>
        <Text style={textStyles.footnote} numberOfLines={1}>
          {subtitle}
        </Text>
      </View>
      {totp ? (
        <TotpCodeDisplay {...totp} compact accessible={false} />
      ) : (
        <View style={styles.hidden}>
          <Ionicons name="eye-outline" size={18} color={colors.textMuted} />
          <Text style={styles.hiddenText}>Show</Text>
        </View>
      )}
    </AnimatedPressable>
  );
};

/** A revealed code at the list's shared clock; the code is recomputed only when its time step changes. */
const LiveCodeRow: React.FC<RowProps & { params: TotpParams }> = (props) => {
  const { params, now } = props;
  const { counter, secondsRemaining } = totpWindow(now, params.period);
  const code = useMemo(() => generateTotp(params, counter * params.period * 1000).code, [params, counter]);
  const totp: TotpState = { code, secondsRemaining, period: params.period };
  return <CodeRowInner {...props} totp={totp} />;
};

const CodeRow = React.memo(function CodeRow(props: RowProps) {
  return props.params ? (
    <LiveCodeRow {...props} params={props.params} />
  ) : (
    <CodeRowInner {...props} totp={null} />
  );
});

type Props = {
  /** Entries with 2FA that match the search, already sorted (`selectCodeEntries`). */
  entries: SecretSummary[];
  /** Any entry in the vault has a code (decides between "no matches" and "none yet"). */
  hasAnyCodes: boolean;
  query: string;
  header: React.ReactElement | null;
  contentStyle: StyleProp<ViewStyle>;
  endPadding: number;
  onOpen: (id: string) => void;
  onLongPress: (id: string) => void;
  onScan: () => void;
  onEnterKey: () => void;
  onClearSearch: () => void;
};

/**
 * The authenticator view: every entry's live 2FA code, tap to copy.
 *
 * Codes are revealed with one `revealAllTotp` call (one prompt per the reveal
 * setting, none right after an unlock) and kept in this component's state only:
 * dropped when the vault locks (`lockVersion`) and when the view unmounts.
 */
const CodesList: React.FC<Props> = ({
  entries,
  hasAnyCodes,
  query,
  header,
  contentStyle,
  endPadding,
  onOpen,
  onLongPress,
  onScan,
  onEnterKey,
  onClearSearch,
}) => {
  const styles = useStyles();
  const { colors } = useTheme();
  const { revealAllTotp, revealTotp, copyTotpValue } = useVaultActions();
  const sessionLocked = useVaultState((s) => s.sessionLocked);
  const lockVersion = useVaultState((s) => s.lockVersion);
  const isFocused = useIsFocused();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const importCodes = useCallback(() => navigation.navigate('TotpScan', { mode: 'import' }), [navigation]);
  const [codes, setCodes] = useState<Record<string, TotpParams> | null>(null);
  /** idle: not asked yet; asking: prompt or reads in flight; declined: auth cancelled. */
  const [phase, setPhase] = useState<'idle' | 'asking' | 'declined'>('idle');
  /** Shared clock for the rows (see the ticker below). */
  const [now, setNow] = useState(() => Date.now());
  const lockVersionRef = useRef(lockVersion);
  lockVersionRef.current = lockVersion;

  // A lock drops every revealed code before the next paint.
  useLayoutEffect(() => {
    setCodes(null);
    setPhase('idle');
  }, [lockVersion]);

  const reveal = useCallback(async () => {
    const version = lockVersionRef.current;
    setPhase('asking');
    const result = await revealAllTotp();
    // A lock while the prompt or reads were running: drop the result.
    if (version !== lockVersionRef.current) return;
    if (result) {
      setNow(Date.now());
      setCodes(result);
      setPhase('idle');
    } else {
      setPhase('declined');
    }
  }, [revealAllTotp]);

  // Ask once when the view is visible and unlocked. A cancelled prompt waits for
  // the "Show codes" button instead of prompting again.
  useEffect(() => {
    if (codes || phase !== 'idle' || !hasAnyCodes || !isFocused || sessionLocked) return;
    void reveal();
  }, [codes, phase, hasAnyCodes, isFocused, sessionLocked, reveal]);

  const copy = useCallback(
    (id: string, params: TotpParams) => {
      void copyTotpValue(id, params).then((ok) => {
        if (ok) haptics.success();
      });
    },
    [copyTotpValue],
  );

  // An entry added after the codes were revealed: show just that one (its own prompt).
  const revealOne = useCallback(
    async (id: string) => {
      const version = lockVersionRef.current;
      const params = await revealTotp(id);
      if (!params || version !== lockVersionRef.current) return;
      haptics.light();
      setCodes((current) => ({ ...(current ?? {}), [id]: params }));
    },
    [revealTotp],
  );

  // One timer for every row (not one per row), only while codes are shown and the screen is focused.
  const showingCodes = !!codes;
  useEffect(() => {
    if (!showingCodes || !isFocused) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      // Next whole second, so countdowns and codes change on time.
      timer = setTimeout(tick, 1000 - (current % 1000) + 5);
    };
    tick();
    return () => clearTimeout(timer);
  }, [showingCodes, isFocused]);

  const renderItem = useCallback(
    ({ item, index }: { item: SecretSummary; index: number }) => (
      <CodeRow
        entry={item}
        params={codes?.[item.id] ?? null}
        now={now}
        isFirst={index === 0}
        isLast={index === entries.length - 1}
        onCopy={copy}
        onReveal={revealOne}
        onOpen={onOpen}
        onLongPress={onLongPress}
      />
    ),
    [codes, copy, entries.length, now, onLongPress, onOpen, revealOne],
  );

  let empty: React.ReactElement | null = null;
  if (!hasAnyCodes) {
    empty = (
      <EmptyState
        icon="shield-checkmark-outline"
        title="No 2FA codes yet"
        body="Scan the QR code a site shows when you turn on two-factor authentication. Codes are made on this device, even offline."
      >
        <Button title="Scan QR code" icon="qr-code-outline" size="lg" onPress={onScan} />
        <Button title="Enter setup key" variant="secondary" icon="keypad-outline" onPress={onEnterKey} />
        <Button title="Import from Google Authenticator" variant="tertiary" onPress={importCodes} />
      </EmptyState>
    );
  } else if (entries.length === 0) {
    empty = (
      <EmptyState icon="search-outline" title="No matches" body={`No 2FA code matches “${query.trim()}”.`}>
        <Button title="Clear search" variant="secondary" onPress={onClearSearch} />
      </EmptyState>
    );
  } else if (!codes && phase === 'declined') {
    empty = (
      <EmptyState
        icon="eye-off-outline"
        title="Codes are hidden"
        body="Confirm it’s you to show your 2FA codes."
      >
        <Button title="Show codes" icon="eye-outline" size="lg" onPress={() => void reveal()} />
      </EmptyState>
    );
  }

  return (
    <FlatList
      style={styles.flex}
      contentContainerStyle={[contentStyle, { paddingBottom: endPadding }]}
      // Hidden or empty: show the explanation instead of rows without codes.
      data={empty || !codes ? [] : entries}
      renderItem={renderItem}
      keyExtractor={(item) => item.id}
      extraData={now}
      ListHeaderComponent={header ?? undefined}
      ListFooterComponent={
        !empty && codes && !query.trim() ? (
          <Button
            title="Import from Google Authenticator"
            icon="download-outline"
            variant="tertiary"
            onPress={importCodes}
            style={styles.importButton}
          />
        ) : undefined
      }
      ListEmptyComponent={
        empty ?? (
          <View style={styles.waiting} accessible accessibilityLabel="Showing your codes…" accessibilityLiveRegion="polite">
            <ActivityIndicator color={colors.accent} />
            <Text style={styles.waitingText}>Showing your codes…</Text>
          </View>
        )
      }
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
      contentInsetAdjustmentBehavior="automatic"
      initialNumToRender={14}
      windowSize={9}
      removeClippedSubviews={Platform.OS === 'android'}
    />
  );
};

export default CodesList;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  flex: { flex: 1 },
  importButton: { marginTop: 12, alignSelf: 'center' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 72,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: colors.surface,
    borderRadius: tile.innerRadius,
    marginBottom: tile.gap,
    overflow: 'hidden',
  },
  top: { borderTopLeftRadius: tile.outerRadius, borderTopRightRadius: tile.outerRadius },
  bottom: {
    borderBottomLeftRadius: tile.outerRadius,
    borderBottomRightRadius: tile.outerRadius,
    marginBottom: 0,
  },
  pressed: { backgroundColor: colors.surfaceRaised },
  body: { flex: 1, minWidth: 0, gap: 2 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { ...textStyles.body, fontWeight: '600', flexShrink: 1 },
  hidden: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8 },
  hiddenText: { ...textStyles.subhead, color: colors.textMuted },
  waiting: { minHeight: 120, alignItems: 'center', justifyContent: 'center', gap: 10 },
  waitingText: { ...textStyles.subhead, color: colors.textMuted },
}));
