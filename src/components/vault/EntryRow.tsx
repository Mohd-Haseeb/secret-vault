import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import {
  AccessibilityActionEvent,
  AccessibilityActionInfo,
  Animated,
  Pressable,
  StyleSheet,
  Text,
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
    entry.pinned ? 'pinned' : null,
    entry.hasTotp ? 'has 2FA code' : null,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <AnimatedPressable
      {...handlers}
      onPress={() => onOpen(entry.id)}
      onLongPress={() => onLongPress(entry.id)}
      delayLongPress={350}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityHint="Opens the item. Long press for quick actions."
      accessibilityActions={entryAccessibilityActions(entry)}
      onAccessibilityAction={onAccessibilityAction}
      android_ripple={{ color: colors.ripple }}
      style={[
        styles.row,
        variant === 'card' ? styles.card : styles.grouped,
        variant === 'grouped' && isFirst && styles.top,
        variant === 'grouped' && isLast && styles.bottom,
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
          {entry.hasTotp ? (
            <View style={styles.totpTag}>
              <Ionicons name="shield-checkmark" size={11} color={colors.success} />
              <Text style={styles.totpText}>2FA</Text>
            </View>
          ) : null}
          {entry.pinned ? <Ionicons name="pin" size={14} color={colors.accent} /> : null}
        </View>
        <Text style={styles.subtitle} numberOfLines={1}>
          {subtitle}
        </Text>
      </View>
      {kind === 'passkey' ? (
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
  pressed: { backgroundColor: colors.surfaceRaised },
  body: { flex: 1, minWidth: 0, gap: 2 },
  noCopy: { width: 10 },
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
