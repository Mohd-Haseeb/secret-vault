import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import {
  ActivityIndicator,
  Animated,
  Pressable,
  StyleProp,
  Text,
  ViewStyle,
} from 'react-native';
import { radii } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import type { ThemeColors } from '../../theme';
import { motion, usePressFeedback } from './motion';

type Variant = 'primary' | 'secondary' | 'tertiary' | 'destructive';

type Props = {
  title: string;
  onPress: () => void;
  /** primary = lime, one per screen; secondary = outlined; tertiary = text only. */
  variant?: Variant;
  size?: 'md' | 'lg';
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
};

function paletteFor(colors: ThemeColors): Record<Variant, { bg: string; fg: string; border: string }> {
  return {
  primary: { bg: colors.accent, fg: colors.onAccent, border: colors.accent },
  secondary: { bg: colors.surfaceRaised, fg: colors.text, border: colors.outline },
  tertiary: { bg: 'transparent', fg: colors.accent, border: 'transparent' },
  destructive: { bg: colors.errorBg, fg: colors.error, border: colors.dangerBorder },
  };
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const Button: React.FC<Props> = ({
  title,
  onPress,
  variant = 'primary',
  size = 'md',
  icon,
  loading,
  disabled,
  fullWidth,
  accessibilityLabel,
  accessibilityHint,
  style,
}) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const p = paletteFor(colors)[variant];
  const inactive = disabled || loading;
  const { scale, pressed, handlers } = usePressFeedback(motion.press.button);
  return (
    <AnimatedPressable
      {...handlers}
      onPress={onPress}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!inactive, busy: !!loading }}
      style={[
        styles.base,
        size === 'lg' ? styles.lg : styles.md,
        { backgroundColor: p.bg, borderColor: p.border },
        fullWidth && styles.full,
        pressed && !inactive && styles.pressed,
        inactive && styles.disabled,
        style,
        { transform: [{ scale }] },
      ]}
    >
      {loading ? (
        <ActivityIndicator color={p.fg} />
      ) : icon ? (
        <Ionicons name={icon} size={size === 'lg' ? 20 : 18} color={p.fg} />
      ) : null}
      {/* Two lines, not "…": long labels must survive large font sizes. */}
      <Text style={[styles.text, { color: p.fg }]} numberOfLines={2}>
        {title}
      </Text>
    </AnimatedPressable>
  );
};

export default React.memo(Button);

const useStyles = makeStyles(({ textStyles }) => ({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: radii.pill,
    borderWidth: 1,
    paddingHorizontal: 20,
  },
  md: { minHeight: 48, paddingVertical: 6 },
  lg: { minHeight: 56, paddingVertical: 8, paddingHorizontal: 24 },
  full: { alignSelf: 'stretch' },
  // M3 Expressive shape morph: round corners square off while pressed.
  pressed: { borderRadius: 14, opacity: 0.92 },
  disabled: { opacity: 0.45 },
  text: { ...textStyles.label, flexShrink: 1, textAlign: 'center' },
}));
