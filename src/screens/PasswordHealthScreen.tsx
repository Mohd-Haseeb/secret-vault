import Ionicons from '@expo/vector-icons/Ionicons';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import FadeIn from '../components/app/FadeIn';
import { animateNextLayout } from '../components/ui/motion';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import IconButton from '../components/IconButton';
import Monogram from '../components/Monogram';
import { Button, EmptyState, haptics, ListRow, Section } from '../components/ui';
import { usePressFeedback, motion } from '../components/ui/motion';
import { RootStackParamList } from '../navigation/types';
import { layout, radii, ThemeColors } from '../theme';
import { makeStyles, useTheme } from '../theming';
import { HealthIssue, PasswordHealthReport, SecretSummary } from '../types';
import { findDuplicateGroups } from '../vault/duplicates';
import { formatIsoDay } from '../vault/expiry';
import { applyDismissed } from '../vault/health';
import { formatRelativeTime } from '../vault/vaultHelpers';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';

type Props = NativeStackScreenProps<RootStackParamList, 'PasswordHealth'>;

type IconName = React.ComponentProps<typeof Ionicons>['name'];

const WEAK_LABELS = ['Very weak', 'Weak', 'Fair', 'Strong', 'Very strong'];

function bandColor(colors: ThemeColors, score: number) {
  if (score >= 80) return colors.success;
  if (score >= 50) return colors.warning;
  return colors.error;
}

function bandTitle(score: number) {
  return score >= 80 ? 'Looking good' : score >= 50 ? 'Needs attention' : 'At risk';
}

type SectionKey = HealthIssue;

const ISSUE_LABELS: Record<HealthIssue, string> = {
  common: 'Common password',
  reused: 'Reused password',
  weak: 'Weak password',
  old: 'Not changed for over a year',
};

const COUNT_MAX_FONT_SCALE = 1.3;

const StatTile: React.FC<{
  label: string;
  count: number | null;
  tint: string;
  glyph: IconName;
  /** Scrolls to the tile's section; only offered when it has entries. */
  onPress?: () => void;
  /** 2x2 grid instead of one row of four. */
  wide?: boolean;
  /** A count worth knowing, not a problem. */
  informational?: boolean;
}> = ({ label, count, tint, glyph, onPress, wide, informational }) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const known = count !== null;
  const ok = known && count === 0;
  const color = !known ? colors.textMuted : ok ? colors.success : tint;
  // Before the first check, show what the tile measures rather than a dash.
  const flagged: IconName = informational ? 'information-circle' : 'alert-circle';
  const icon: IconName = !known ? glyph : ok ? 'checkmark-circle' : flagged;
  const { scale, pressed, handlers } = usePressFeedback(motion.press.chip);
  const content = (
    <>
      <View style={styles.tileTop}>
        {known ? <Text style={[styles.tileCount, { color }]} maxFontSizeMultiplier={COUNT_MAX_FONT_SCALE}>
            {count}
          </Text> : null}
        <Ionicons name={icon} size={known ? 18 : 24} color={color} />
      </View>
      <Text
        style={styles.tileLabel}
        numberOfLines={1}
        adjustsFontSizeToFit
        maxFontSizeMultiplier={COUNT_MAX_FONT_SCALE}
      >
        {label}
      </Text>
    </>
  );
  const a11yLabel = known ? `${label}: ${count}` : `${label}: not checked yet`;
  if (!onPress || !known || count === 0) {
    return (
      <View style={[styles.tile, wide && styles.tileWide]} accessible accessibilityLabel={a11yLabel}>
        {content}
      </View>
    );
  }
  return (
    <AnimatedPressable
      {...handlers}
      onPress={() => {
        haptics.selection();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={a11yLabel}
      accessibilityHint={`Shows the ${label.toLowerCase()} passwords`}
      android_ripple={{ color: colors.ripple }}
      style={[styles.tile, wide && styles.tileWide, pressed && styles.tilePressed, { transform: [{ scale }] }]}
    >
      {content}
    </AnimatedPressable>
  );
};

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** Largest text scale for the score number; the ring grows with it. */
const SCORE_MAX_FONT_SCALE = 1.5;
const RING_SIZE = 72;

const PasswordHealthScreen: React.FC<Props> = ({ navigation }) => {
  const { colors, textStyles } = useTheme();
  const styles = useStyles();
  const { fontScale, width } = useWindowDimensions();
  const narrow = width < 360 || fontScale > 1.15;
  const { analyzePasswordHealth, setHealthIgnored } = useVaultActions();
  const entries = useVaultState((s) => s.entries);
  const lockVersion = useVaultState((s) => s.lockVersion);
  const [rawReport, setReport] = useState<PasswordHealthReport | null>(null);
  const [running, setRunning] = useState(false);
  // Signature of what the report was computed from; activity stamps (viewed/copied) don't count.
  const entriesKey = useMemo(
    // Only what the analysis reads: the password-change stamp (not updatedAt, which a pin or note edit moves).
    () =>
      entries
        .map((e) => {
          const expiry =
            e.kind === 'card' || e.kind === 'identity'
              ? (e.fields?.find((f) => f.key === 'expiry')?.value ?? '')
              : '';
          return `${e.id}:${e.kind ?? ''}:${e.passwordChangedAt ?? ''}:${e.createdAt}:${e.hasTotp ? 1 : 0}:${e.websites?.length ?? 0}:${expiry}`;
        })
        .join('|'),
    [entries],
  );
  const [reportKey, setReportKey] = useState<string | null>(null);
  const stale = rawReport !== null && reportKey !== entriesKey;
  // A report for entries that have since changed is not shown; the intro asks for a new check.
  const report = stale ? null : rawReport;

  const [showDismissed, setShowDismissed] = useState(false);

  // Results hold no secrets, but are dropped on lock like everything else.
  useEffect(() => {
    setReport(null);
    setReportKey(null);
    setShowDismissed(false);
  }, [lockVersion]);

  const lockVersionRef = useRef(lockVersion);
  lockVersionRef.current = lockVersion;
  const entriesKeyRef = useRef(entriesKey);
  entriesKeyRef.current = entriesKey;
  const run = async () => {
    if (running) return;
    const startedAt = lockVersionRef.current;
    const startedKey = entriesKeyRef.current;
    setRunning(true);
    try {
      // Always asks for device auth: passwords have to be read to compare them.
      const next = await analyzePasswordHealth();
      // A report that finishes after a lock is dropped, like the one on screen.
      if (next && lockVersionRef.current === startedAt) {
        animateNextLayout('expand');
        setReport(next);
        setReportKey(startedKey);
      }
    } finally {
      setRunning(false);
    }
  };

  const byId = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries]);
  // Metadata only (username + sites), so it needs no device auth and shows before a check.
  const duplicateGroups = useMemo(() => findDuplicateGroups(entries).length, [entries]);

  // Summary tiles jump to their section. Offsets are relative to the body
  // wrapper, whose own offset in the scroll content is kept separately.
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const bodyY = useRef(0);
  const sectionY = useRef<Partial<Record<SectionKey, number>>>({});
  const jumpTo = (key: SectionKey) => {
    const y = sectionY.current[key];
    if (y === undefined) return;
    scrollRef.current?.scrollTo({ y: Math.max(0, bodyY.current + y - layout.gutter), animated: true });
  };

  const ringSize = Math.round(RING_SIZE * Math.min(Math.max(fontScale, 1), SCORE_MAX_FONT_SCALE));
  const open = (secretID: string) => navigation.navigate('SecretDetail', { secretID });

  // Dismissals are read from the live entries, so they apply without a new check.
  const visible = useMemo(() => (report ? applyDismissed(report, entries) : null), [report, entries]);

  const dismiss = (entry: SecretSummary, issue: HealthIssue) => {
    haptics.light();
    animateNextLayout();
    void setHealthIgnored(entry.id, [...(entry.healthIgnored ?? []), issue]);
  };
  const restore = (entry: SecretSummary, issue: HealthIssue) => {
    haptics.light();
    animateNextLayout('expand');
    void setHealthIgnored(
      entry.id,
      (entry.healthIgnored ?? []).filter((other) => other !== issue),
    );
  };

  type Action = { icon: IconName; label: string; onPress: () => void };
  const row = (entry: SecretSummary | undefined, key: string, note?: string, action?: Action) => {
    if (!entry) return null;
    const content = (
      <ListRow
        key={action ? undefined : key}
        leading={<Monogram label={entry.label} size={36} />}
        title={entry.label}
        subtitle={note ?? entry.username}
        subtitleLines={2}
        onPress={() => open(entry.id)}
        accessibilityHint="Opens the entry"
        chevron={!action}
        style={action ? styles.actionRowMain : undefined}
      />
    );
    if (!action) return content;
    // Beside the row, not inside it: a screen reader can't reach a button within a button.
    return (
      <View key={key} style={styles.actionRow}>
        {content}
        <IconButton name={action.icon} label={action.label} onPress={action.onPress} />
      </View>
    );
  };
  const issueRow = (id: string, issue: HealthIssue, note: string | undefined) => {
    const entry = byId.get(id);
    return row(
      entry,
      `${issue}-${id}`,
      note,
      entry && {
        icon: 'close',
        label: `Dismiss ${ISSUE_LABELS[issue].toLowerCase()} warning for ${entry.label}`,
        onPress: () => dismiss(entry, issue),
      },
    );
  };

  const hero = (
    <Section plain>
      {report && visible ? (
        <View style={styles.scoreRow}>
          <View
            style={[
              styles.ring,
              {
                borderColor: bandColor(colors, visible!.score),
                width: ringSize,
                height: ringSize,
                borderRadius: ringSize / 2,
              },
            ]}
            accessible
            accessibilityLabel={`Health score ${visible!.score} out of 100`}
          >
            <Text
              style={[textStyles.title, { color: bandColor(colors, visible!.score) }]}
              maxFontSizeMultiplier={SCORE_MAX_FONT_SCALE}
            >
              {visible!.score}
            </Text>
          </View>
          <View style={styles.scoreCopy}>
            <Text style={textStyles.headline} accessibilityRole="header">
              {bandTitle(visible!.score)}
            </Text>
            <Text style={textStyles.subhead}>
              {report.checkedCount} password{report.checkedCount === 1 ? '' : 's'} checked{' '}
              {formatRelativeTime(report.generatedAt)}
            </Text>
          </View>
        </View>
      ) : (
        <View style={styles.intro}>
          <Text style={textStyles.headline} accessibilityRole="header">
            {stale ? 'Out of date. Check again.' : 'Check your passwords'}
          </Text>
          <Text style={textStyles.subhead}>
            {stale ? 'Your entries changed since the last check. ' : ''}Finds weak, common and reused passwords, and notes ones not changed for a year. Everything is checked
            on this device. You’ll be asked to unlock because passwords have to be read to compare them.
          </Text>
        </View>
      )}
      <View style={styles.tiles}>
        <StatTile
          label="Weak"
          glyph="lock-open-outline"
          count={visible ? visible.weak.length : null}
          tint={colors.error}
          wide={narrow}
          onPress={() => jumpTo('weak')}
        />
        <StatTile
          label="Common"
          glyph="warning-outline"
          count={visible ? visible.common.length : null}
          tint={colors.error}
          wide={narrow}
          onPress={() => jumpTo('common')}
        />
        <StatTile
          label="Reused"
          glyph="copy-outline"
          count={visible ? visible.reused.length : null}
          tint={colors.error}
          wide={narrow}
          onPress={() => jumpTo('reused')}
        />
        <StatTile
          label="Old"
          glyph="time-outline"
          count={visible ? visible.old.length : null}
          tint={colors.info}
          informational
          wide={narrow}
          onPress={() => jumpTo('old')}
        />
      </View>
      <Button
        title={running ? 'Checking…' : report ? 'Check again' : 'Check passwords'}
        icon={report ? 'refresh' : 'pulse-outline'}
        variant={report ? 'secondary' : 'primary'}
        onPress={() => void run()}
        loading={running}
        fullWidth
        style={styles.heroButton}
      />
    </Section>
  );

  let body: React.ReactNode = null;
  if (report && visible) {
    const expiringCards = report.expiringCards ?? [];
    const oldApiKeys = report.oldApiKeys ?? [];
    const allGood =
      visible.common.length === 0 &&
      visible.reused.length === 0 &&
      visible.weak.length === 0 &&
      expiringCards.length === 0 &&
      oldApiKeys.length === 0;
    if (report.checkedCount === 0 && expiringCards.length === 0 && oldApiKeys.length === 0) {
      body = (
        <EmptyState
          icon="key-outline"
          title="No passwords to check"
          body="Add logins or Wi-Fi networks with passwords, then run the check."
        />
      );
    } else {
      const reusedRows = visible.reused.map(({ id, others }) => {
        const names = others.map((other) => byId.get(other)?.label).filter(Boolean) as string[];
        const note = names.length
          ? `Same password as ${names.slice(0, 2).join(', ')}${names.length > 2 ? ` and ${names.length - 2} more` : ''}`
          : undefined;
        return issueRow(id, 'reused', note);
      });
      const commonRows = visible.common.map((id) => issueRow(id, 'common', 'Found in leaked-password lists'));
      const weakRows = visible.weak.map((w) => issueRow(w.id, 'weak', WEAK_LABELS[w.score]));
      const oldRows = visible.old.map((o) =>
        issueRow(o.id, 'old', `Changed ${formatRelativeTime(o.changedAt)}`),
      );
      const dismissedRows = visible.dismissed.map(({ id, issue }) => {
        const entry = byId.get(id);
        return row(
          entry,
          `dismissed-${issue}-${id}`,
          ISSUE_LABELS[issue],
          entry && {
            icon: 'arrow-undo-outline',
            label: `Restore ${ISSUE_LABELS[issue].toLowerCase()} warning for ${entry.label}`,
            onPress: () => restore(entry, issue),
          },
        );
      });
      const cardRows = expiringCards.map((c) =>
        row(
          byId.get(c.id),
          `card-${c.id}`,
          `${c.expired ? 'Expired' : 'Expires'} ${formatIsoDay(c.expiry)}`,
        ),
      );
      const oldApiKeyRows = oldApiKeys.map((k) =>
        row(byId.get(k.id), `api-${k.id}`, `Changed ${formatRelativeTime(k.changedAt)}`),
      );
      const noTotpRows = report.withoutTotp.map((id) => row(byId.get(id), `t${id}`));
      const section = (title: string, footer: string, rows: React.ReactNode[], key?: SectionKey) => {
        const present = rows.filter(Boolean);
        if (present.length === 0) return null;
        return (
          <View
            onLayout={
              key
                ? (e) => {
                    sectionY.current[key] = e.nativeEvent.layout.y;
                  }
                : undefined
            }
          >
            <Section title={`${title} · ${present.length}`} footer={footer}>
              {present}
            </Section>
          </View>
        );
      };
      body = (
        <>
          {allGood ? (
            <EmptyState
              icon="shield-checkmark-outline"
              title="All passwords look healthy"
              body="No weak, common or reused passwords. Check again after you add or change logins."
            />
          ) : null}
          {section(
            'Common',
            'These appear in public lists of leaked passwords, so attackers try them first. Replace each with a generated password. This is an offline check against a bundled list, not a live breach lookup.',
            commonRows,
            'common',
          )}
          {section('Reused', 'Each of these shares its password with another entry. Give each its own.', reusedRows, 'reused')}
          {section('Weak', 'Easy to guess or crack. Replace with a generated password.', weakRows, 'weak')}
          {section('Old', 'Not changed for over a year. Fine if it’s strong and only used here.', oldRows, 'old')}
          {section(
            'Cards and IDs',
            'Expired, or expiring soon: cards within 60 days, ID documents within 180 days. Many countries want six months left on a passport.',
            cardRows,
          )}
          {section('Old API keys', 'API keys unchanged for over a year.', oldApiKeyRows)}
          {section('Without 2FA', 'For information: logins with a website but no 2FA code stored here.', noTotpRows)}
          {dismissedRows.length > 0 ? (
            <Section
              footer={
                showDismissed
                  ? 'Dismissed warnings don’t count towards the score. They come back when the password changes.'
                  : undefined
              }
            >
              <ListRow
                icon={showDismissed ? 'chevron-up' : 'chevron-down'}
                title={`Dismissed · ${dismissedRows.length}`}
                chevron={false}
                accessibilityHint={showDismissed ? 'Hides dismissed warnings' : 'Shows dismissed warnings'}
                onPress={() => {
                  animateNextLayout(showDismissed ? 'list' : 'expand');
                  setShowDismissed(!showDismissed);
                }}
              />
              {showDismissed ? dismissedRows : null}
            </Section>
          ) : null}
        </>
      );
    }
  }

  return (
    <ScrollView ref={scrollRef} style={styles.screen} contentContainerStyle={styles.content}>
      {hero}
      {duplicateGroups > 0 ? (
        <Section>
          <ListRow
            icon="copy-outline"
            title="Duplicate logins"
            subtitle={
              duplicateGroups === 1
                ? '1 login is saved more than once. Review and merge.'
                : `${duplicateGroups} logins are saved more than once. Review and merge.`
            }
            onPress={() => navigation.navigate('Duplicates')}
          />
        </Section>
      ) : null}
      {body ? (
        <View
          onLayout={(e) => {
            bodyY.current = e.nativeEvent.layout.y;
          }}
        >
          <FadeIn rise>{body}</FadeIn>
        </View>
      ) : null}
    </ScrollView>
  );
};

export default PasswordHealthScreen;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  screen: { flex: 1 },
  content: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: layout.gutter,
    paddingBottom: 48,
  },
  intro: { gap: 6 },
  scoreRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  ring: {
    borderWidth: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scoreCopy: { flex: 1, gap: 4 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 16 },
  tile: {
    flex: 1,
    minWidth: 0,
    backgroundColor: colors.surfaceRaised,
    borderRadius: radii.sm,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 2,
  },
  tileWide: { flexGrow: 0, flexShrink: 0, flexBasis: '47%' },
  tilePressed: { backgroundColor: colors.surface },
  tileTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  tileCount: textStyles.title,
  tileLabel: { ...textStyles.caption, color: colors.textMuted },
  heroButton: { marginTop: 16 },
  actionRow: { flexDirection: 'row', alignItems: 'center', paddingRight: 4 },
  actionRowMain: { flex: 1 },
}));
