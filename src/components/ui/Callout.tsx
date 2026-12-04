import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useEffect, useRef } from 'react';
import { Animated, Pressable, StyleProp, Text, View, ViewStyle } from 'react-native';
import { MIN_TOUCH, radii, touchHitSlop } from '../../theme';
import type { ThemeColors } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { dur, motion, useReducedMotion } from './motion';

type Tone = 'info' | 'success' | 'warning' | 'danger';

type Props = {
  tone?: Tone;
  title: string;
  body?: string;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  /** Text button at the bottom of the callout. */
  actionLabel?: string;
  onAction?: () => void;
  /** Shows a close (x) button. */
  onDismiss?: () => void;
  style?: StyleProp<ViewStyle>;
};

function tonesFor(colors: ThemeColors): Record<Tone, { fg: string; bg: string; border: string; icon: Props['icon'] }> {
  return {
  info: { fg: colors.info, bg: colors.infoBg, border: colors.infoBorder, icon: 'information-circle' },
  success: { fg: colors.success, bg: colors.successBg, border: colors.successBorder, icon: 'checkmark-circle' },
  warning: { fg: colors.warning, bg: colors.warningBg, border: colors.warningBorder, icon: 'warning' },
  danger: { fg: colors.error, bg: colors.errorBg, border: colors.dangerBorder, icon: 'alert-circle' },
  };
}

/** Inline, in-flow notice (setup nudges, warnings). Not a toast. */
const Callout: React.FC<Props> = ({ tone = 'info', title, body, icon, actionLabel, onAction, onDismiss, style }) => {
  const { colors, textStyles } = useTheme();
  const styles = useStyles();
  const t = tonesFor(colors)[tone];
  const reduced = useReducedMotion();
  const appear = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(appear, {
      toValue: 1,
      duration: dur(motion.duration.medium, reduced),
      easing: motion.easing.decelerate,
      useNativeDriver: true,
    }).start();
  }, [appear, reduced]);
  return (
    <Animated.View
      style={[
        styles.box,
        { backgroundColor: t.bg, borderColor: t.border },
        style,
        {
          opacity: appear,
          transform: [
            { translateY: appear.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) },
          ],
        },
      ]}
      accessibilityRole="summary"
    >
      <Ionicons name={icon ?? t.icon} size={22} color={t.fg} />
      <View style={styles.body}>
        <Text style={textStyles.headline}>{title}</Text>
        {body ? <Text style={[textStyles.subhead, styles.text]}>{body}</Text> : null}
        {actionLabel && onAction ? (
          <Pressable
            onPress={onAction}
            hitSlop={touchHitSlop}
            accessibilityRole="button"
            style={styles.action}
          >
            <Text style={[styles.actionText, { color: t.fg }]}>{actionLabel}</Text>
          </Pressable>
        ) : null}
      </View>
      {onDismiss ? (
        <Pressable
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel={`Dismiss: ${title}`}
          // 48 dp target; the negative margin keeps the glyph where it was.
          style={styles.dismiss}
        >
          <Ionicons name="close" size={20} color={colors.textMuted} />
        </Pressable>
      ) : null}
    </Animated.View>
  );
};

export default Callout;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  box: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    padding: 14,
    borderRadius: radii.md,
    borderWidth: 1,
  },
  body: { flex: 1, gap: 4 },
  text: { color: colors.textSoft },
  action: { alignSelf: 'flex-start', marginTop: 6, minHeight: 32, justifyContent: 'center' },
  actionText: { ...textStyles.labelSmall },
  dismiss: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    margin: -14,
  },
}));
