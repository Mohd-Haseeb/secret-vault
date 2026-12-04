import Ionicons from '@expo/vector-icons/Ionicons';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import FadeIn from '../components/app/FadeIn';
import { animateNextLayout } from '../components/ui/motion';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import Monogram from '../components/Monogram';
import { Button, EmptyState, haptics, ListRow, Section } from '../components/ui';
import { usePressFeedback, motion } from '../components/ui/motion';
import { RootStackParamList } from '../navigation/types';
import { layout, radii, ThemeColors } from '../theme';
import { makeStyles, useTheme } from '../theming';
import { PasswordHealthReport, SecretSummary } from '../types';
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

type SectionKey = 'reused' | 'weak' | 'old';

const StatTile: React.FC<{
  label: string;
  count: number | null;
  tint: string;
  glyph: IconName;
  /** Scrolls to the tile's section; only offered when it has entries. */
  onPress?: () => void;
}> = ({ label, count, tint, glyph, onPress }) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const known = count !== null;
  const ok = known && count === 0;
  const color = !known ? colors.textMuted : ok ? colors.success : tint;
  // Before the first check, show what the tile measures rather than a dash.
  const icon: IconName = !known ? glyph : ok ? 'checkmark-circle' : 'alert-circle';
  const { scale, pressed, handlers } = usePressFeedback(motion.press.chip);
  const content = (
    <>
      <View style={styles.tileTop}>
        {known ? <Text style={[styles.tileCount, { color }]}>{count}</Text> : null}
        <Ionicons name={icon} size={known ? 18 : 24} color={color} />
      </View>
      <Text style={styles.tileLabel}>{label}</Text>
    </>
  );
  const a11yLabel = known ? `${label}: ${count}` : `${label}: not checked yet`;
  if (!onPress || !known || count === 0) {
    return (
      <View style={styles.tile} accessible accessibilityLabel={a11yLabel}>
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
      style={[styles.tile, pressed && styles.tilePressed, { transform: [{ scale }] }]}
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
  const { analyzePasswordHealth } = useVaultActions();
  const entries = useVaultState((s) => s.entries);
  const lockVersion = useVaultState((s) => s.lockVersion);
  const [report, setReport] = useState<PasswordHealthReport | null>(null);
  const [running, setRunning] = useState(false);

  // Results hold no secrets, but are dropped on lock like everything else.
  useEffect(() => {
    setReport(null);
  }, [lockVersion]);

  const lockVersionRef = useRef(lockVersion);
  lockVersionRef.current = lockVersion;
  const run = async () => {
    if (running) return;
    const startedAt = lockVersionRef.current;
    setRunning(true);
    try {
      // Always asks for device auth: passwords have to be read to compare them.
      const next = await analyzePasswordHealth();
      // A report that finishes after a lock is dropped, like the one on screen.
      if (next && lockVersionRef.current === startedAt) {
        animateNextLayout('expand');
        setReport(next);
      }
    } finally {
      setRunning(false);
    }
  };

  const byId = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries]);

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

  const { fontScale } = useWindowDimensions();
  const ringSize = Math.round(RING_SIZE * Math.min(Math.max(fontScale, 1), SCORE_MAX_FONT_SCALE));
  const open = (secretID: string) => navigation.navigate('SecretDetail', { secretID });

  const row = (entry: SecretSummary | undefined, key: string, note?: string) => {
    if (!entry) return null;
    return (
      <ListRow
        key={key}
        leading={<Monogram label={entry.label} size={36} />}
        title={entry.label}
        subtitle={note ?? entry.username}
        subtitleLines={2}
        onPress={() => open(entry.id)}
        accessibilityHint="Opens the entry"
      />
    );
  };

  const reusedCount = report ? report.reused.reduce((n, g) => n + g.length, 0) : null;

  const hero = (
    <Section plain>
      {report ? (
        <View style={styles.scoreRow}>
          <View
            style={[
              styles.ring,
              {
                borderColor: bandColor(colors, report.score),
                width: ringSize,
                height: ringSize,
                borderRadius: ringSize / 2,
              },
            ]}
            accessible
            accessibilityLabel={`Health score ${report.score} out of 100`}
          >
            <Text
              style={[textStyles.title, { color: bandColor(colors, report.score) }]}
              maxFontSizeMultiplier={SCORE_MAX_FONT_SCALE}
            >
              {report.score}
            </Text>
          </View>
          <View style={styles.scoreCopy}>
            <Text style={textStyles.headline} accessibilityRole="header">
              {bandTitle(report.score)}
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
            Check your passwords
          </Text>
          <Text style={textStyles.subhead}>
            Finds weak, reused and old passwords. Everything is checked on this device. You’ll be asked
            to unlock because passwords have to be read to compare them.
          </Text>
        </View>
      )}
      <View style={styles.tiles}>
        <StatTile
          label="Weak"
          glyph="lock-open-outline"
          count={report ? report.weak.length : null}
          tint={colors.error}
          onPress={() => jumpTo('weak')}
        />
        <StatTile
          label="Reused"
          glyph="copy-outline"
          count={reusedCount}
          tint={colors.error}
          onPress={() => jumpTo('reused')}
        />
        <StatTile
          label="Old"
          glyph="time-outline"
          count={report ? report.old.length : null}
          tint={colors.warning}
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
  if (report) {
    const allGood = report.reused.length === 0 && report.weak.length === 0 && report.old.length === 0;
    if (report.checkedCount === 0) {
      body = (
        <EmptyState
          icon="key-outline"
          title="No passwords to check"
          body="Add logins or Wi-Fi networks with passwords, then run the check."
        />
      );
    } else {
      const reusedRows = report.reused.flatMap((group, gi) =>
        group.map((id) => {
          const others = group
            .filter((other) => other !== id)
            .map((other) => byId.get(other)?.label)
            .filter(Boolean) as string[];
          const note = others.length
            ? `Same password as ${others.slice(0, 2).join(', ')}${others.length > 2 ? ` and ${others.length - 2} more` : ''}`
            : undefined;
          return row(byId.get(id), `r${gi}-${id}`, note);
        }),
      );
      const weakRows = report.weak.map((w) => row(byId.get(w.id), `w${w.id}`, WEAK_LABELS[w.score]));
      const oldRows = report.old.map((o) =>
        row(byId.get(o.id), `o${o.id}`, `Changed ${formatRelativeTime(o.changedAt)}`),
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
              body="No weak, reused or year-old passwords. Check again after you add or change logins."
            />
          ) : null}
          {section('Reused', 'Each of these shares its password with another entry. Give each its own.', reusedRows, 'reused')}
          {section('Weak', 'Easy to guess or crack. Replace with a generated password.', weakRows, 'weak')}
          {section('Old', 'Unchanged for over a year.', oldRows, 'old')}
          {section('Without 2FA', 'For information: logins with a website but no 2FA code stored here.', noTotpRows)}
        </>
      );
    }
  }

  return (
    <ScrollView ref={scrollRef} style={styles.screen} contentContainerStyle={styles.content}>
      {hero}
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
  tiles: { flexDirection: 'row', gap: 10, marginTop: 16 },
  tile: {
    flex: 1,
    backgroundColor: colors.surfaceRaised,
    borderRadius: radii.sm,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 2,
  },
  tilePressed: { backgroundColor: colors.surface },
  tileTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  tileCount: textStyles.title,
  tileLabel: { ...textStyles.caption, color: colors.textMuted },
  heroButton: { marginTop: 16 },
}));
