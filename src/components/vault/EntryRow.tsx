import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import {
  AccessibilityActionEvent,
  AccessibilityActionInfo,
  Animated,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { radii, tile } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { SecretSummary } from '../../types';
import { ENTRY_TEMPLATES, resolveEntryKind } from '../../vault/templates';
import { useVaultActions } from '../../vault/VaultProvider';
import IconButton from '../IconButton';
import Monogram from '../Monogram';
import { haptics } from '../ui/haptics';
import { motion, usePressFeedback } from '../ui/motion';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type IconName = React.ComponentProps<typeof Ionicons>['name'];

export type EntryRowProps = {
  entry: SecretSummary;
  onOpen: (id: string) => void;
  onCopy: (id: string) => void;
  onLongPress: (id: string) => void;
  selectionMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
  /**
   * grouped: one M3 segmented tile in a group (phone list); `isFirst`/`isLast`
   * give the group its large outer corners, like `Section`.
   * card: a standalone card (wide-window grid).
   */
  variant?: 'grouped' | 'card';
  isFirst?: boolean;
  isLast?: boolean;
};

/** Second line: username, else folder, else the entry type. */
export function entrySubtitle(entry: SecretSummary): string {
  if (entry.kind === 'passkey') {
    const rp = entry.fields?.find((f) => f.key === 'rpId')?.value;
    return [rp, entry.username].filter(Boolean).join(' · ') || ENTRY_TEMPLATES.passkey.title;
  }
  if (entry.kind === 'identity') {
    const value = (key: string) => entry.fields?.find((f) => f.key === key)?.value;
    const type = ENTRY_TEMPLATES.identity.fields
      .find((f) => f.key === 'docType')
      ?.options?.find((o) => o.value !== 'other' && o.value === value('docType'))?.label;
    return [type ?? ENTRY_TEMPLATES.identity.title, value('holder')].filter(Boolean).join(' · ');
  }
  return entry.username || entry.collection || ENTRY_TEMPLATES[resolveEntryKind(entry)].title;
}

/**
 * Screen-reader actions for a row. The copy button sits inside the row's
 * accessible Pressable, where VoiceOver can't focus it, so copying is offered
 * as actions on the row too (same choices as the quick-actions sheet).
 */
export function entryAccessibilityActions(entry: SecretSummary): AccessibilityActionInfo[] {
  const kind = resolveEntryKind(entry);
  const actions: AccessibilityActionInfo[] = [];
  // A code-only login has no password (its 2FA action follows).
  if (kind !== 'passkey' && !entry.codeOnly) {
    actions.push({ name: 'copy', label: `Copy ${ENTRY_TEMPLATES[kind].primaryLabel.toLowerCase()}` });
  }
  if (entry.username) actions.push({ name: 'copyUsername', label: 'Copy username' });
  if (entry.hasTotp) actions.push({ name: 'copyTotp', label: 'Copy 2FA code' });
  actions.push({ name: 'longpress', label: 'Quick actions' });
  return actions;
}

/**
 * One vault entry. Never loads secret values: copy goes through the
 * auth-gated `copySecret` passed in as `onCopy`.
 */
const EntryRow: React.FC<EntryRowProps> = ({
  entry,
  onOpen,
  onCopy,
  onLongPress,
  selectionMode = false,
  selected = false,
  onToggleSelect,
  variant = 'grouped',
  isFirst = true,
  isLast = true,
}) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const kind = resolveEntryKind(entry);
  const template = ENTRY_TEMPLATES[kind];
  const subtitle = entrySubtitle(entry);
  // Stable actions object: reading it doesn't re-render the row on vault changes.
  const { copyUsername, copyTotpCode } = useVaultActions();
  const { scale, pressed, handlers } = usePressFeedback(motion.press.row);
  // At large text the badges would squeeze the title away: they move to the subtitle line.
  const { fontScale } = useWindowDimensions();
  const badgesBelow = fontScale > 1.2;
  const onAccessibilityAction = (e: AccessibilityActionEvent) => {
    const copiedOk = (ok: boolean) => {
      if (ok) haptics.success();
    };
    switch (e.nativeEvent.actionName) {
      case 'longpress':
        onLongPress(entry.id);
        break;
      case 'copy':
        onCopy(entry.id);
        break;
      case 'copyUsername':
        void copyUsername(entry.id).then(copiedOk);
        break;
      case 'copyTotp':
        void copyTotpCode(entry.id).then(copiedOk);
        break;
    }
  };
  const a11y = [
    entry.label,
    subtitle,
    selectionMode ? (selected ? 'selected' : 'not selected') : null,
    entry.needsReview ? 'new, saved from autofill' : null,
    entry.pinned ? 'pinned' : null,
    entry.hasTotp ? 'has 2FA code' : null,
  ]
    .filter(Boolean)
    .join(', ');

  const handlePress = () => {
    if (selectionMode) {
      haptics.selection();
      (onToggleSelect ?? onOpen)(entry.id);
      return;
    }
    onOpen(entry.id);
  };

  const badges =
    entry.hasTotp || entry.needsReview ? (
      <>
        {entry.hasTotp ? (
          <View style={styles.totpTag}>
            <Ionicons name="shield-checkmark" size={11} color={colors.success} />
            <Text style={styles.totpText}>2FA</Text>
          </View>
        ) : null}
        {entry.needsReview ? (
          <View style={styles.newTag}>
            <Text style={styles.newText}>New</Text>
          </View>
        ) : null}
      </>
    ) : null;

  return (
    <AnimatedPressable
      {...handlers}
      onPress={handlePress}
      onLongPress={selectionMode ? undefined : () => onLongPress(entry.id)}
      delayLongPress={350}
      accessibilityRole={selectionMode ? 'checkbox' : 'button'}
      accessibilityState={selectionMode ? { checked: selected, selected } : undefined}
      accessibilityLabel={a11y}
      accessibilityHint={selectionMode ? 'Toggles selection' : 'Opens the entry. Long press for quick actions.'}
      accessibilityActions={selectionMode ? undefined : entryAccessibilityActions(entry)}
      onAccessibilityAction={selectionMode ? undefined : onAccessibilityAction}
      android_ripple={{ color: colors.ripple }}
      style={[
        styles.row,
        variant === 'card' ? styles.card : styles.grouped,
        variant === 'grouped' && isFirst && styles.top,
        variant === 'grouped' && isLast && styles.bottom,
        selectionMode && selected && styles.selectedRow,
        pressed && styles.pressed,
        { transform: [{ scale }] },
      ]}
    >
      <View>
        <Monogram label={entry.label} size={40} />
        {kind !== 'login' ? (
          <View style={styles.kindBadge}>
            <Ionicons name={template.icon as IconName} size={11} color={colors.accent} />
          </View>
        ) : null}
      </View>
      <View style={styles.body}>
        <View style={styles.titleLine}>
          <Text style={styles.title} numberOfLines={1}>
            {entry.label}
          </Text>
          {badgesBelow ? null : badges}
          {entry.pinned ? <Ionicons name="pin" size={14} color={colors.accent} /> : null}
        </View>
        {badgesBelow && badges ? <View style={styles.badgeLine}>{badges}</View> : null}
        <Text style={styles.subtitle} numberOfLines={1}>
          {subtitle}
        </Text>
      </View>
      {selectionMode ? (
        <View style={styles.selectCheck}>
          <Ionicons
            name={selected ? 'checkmark-circle' : 'ellipse-outline'}
            size={24}
            color={selected ? colors.accent : colors.outline}
          />
        </View>
      ) : kind === 'passkey' ? (
        // A passkey's private key is never copyable.
        <View style={styles.noCopy} />
      ) : (
        <IconButton
          name="copy-outline"
          label={`Copy ${entry.codeOnly ? '2FA code' : template.primaryLabel.toLowerCase()} for ${entry.label}`}
          onPress={() => onCopy(entry.id)}
          size={20}
        />
      )}
    </AnimatedPressable>
  );
};

export default React.memo(EntryRow);

const useStyles = makeStyles(({ colors, textStyles }) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 64,
    paddingLeft: 14,
    paddingRight: 4,
    paddingVertical: 8,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  grouped: { borderRadius: tile.innerRadius, marginBottom: tile.gap },
  top: { borderTopLeftRadius: tile.outerRadius, borderTopRightRadius: tile.outerRadius },
  bottom: {
    borderBottomLeftRadius: tile.outerRadius,
    borderBottomRightRadius: tile.outerRadius,
    marginBottom: 0,
  },
  card: {
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
  },
  selectedRow: {
    backgroundColor: colors.accentTint,
  },
  selectCheck: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { backgroundColor: colors.surfaceRaised },
  body: { flex: 1, minWidth: 0, gap: 2 },
  noCopy: { width: 10 },
  badgeLine: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { ...textStyles.body, fontWeight: '600', flexShrink: 1 },
  subtitle: textStyles.footnote,
  kindBadge: {
    position: 'absolute',
    right: -4,
    bottom: -4,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  newTag: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
  },
  newText: { ...textStyles.caption, fontWeight: '700', color: colors.onAccent },
  totpTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: radii.pill,
    backgroundColor: colors.successBg,
  },
  totpText: { ...textStyles.caption, color: colors.success, fontWeight: '800' },
}));
