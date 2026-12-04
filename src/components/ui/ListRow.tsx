import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import {
  ActivityIndicator,
  Animated,
  Pressable,
  StyleProp,
  Text,
  useWindowDimensions,
  View,
  ViewStyle,
} from 'react-native';
import { layout } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { haptics } from './haptics';
import { motion, usePressFeedback } from './motion';
import Switch from './Switch';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

type Props = {
  title: string;
  /** Second line under the title. */
  subtitle?: string;
  /** Right-aligned value text (e.g. "5 minutes"). */
  value?: string;
  /** Ionicons glyph in a tinted rounded square. */
  icon?: IconName;
  /** Tint of the icon square; defaults to the accent. */
  iconColor?: string;
  /** Custom leading element (e.g. a Monogram); overrides `icon`. */
  leading?: React.ReactNode;
  /** Custom trailing element; rendered before the chevron. */
  trailing?: React.ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  /** Shows a chevron (navigation). Defaults to true when onPress is set and no switch. */
  chevron?: boolean;
  /** Renders a Switch; the whole row toggles it. */
  switchValue?: boolean;
  onSwitchChange?: (value: boolean) => void;
  destructive?: boolean;
  disabled?: boolean;
  loading?: boolean;
  accessibilityLabel?: string;
  /** Overrides the default "button" role (e.g. "radio" with `selected`). */
  accessibilityRole?: 'radio' | 'button';
  selected?: boolean;
  accessibilityHint?: string;
  /** Allow the subtitle to wrap (default 2 lines). */
  subtitleLines?: number;
  style?: StyleProp<ViewStyle>;
};

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** From this system font scale up, `value` wraps under the title. */
const STACK_VALUE_FONT_SCALE = 1.3;

/** One row of a `Section`: icon, title/subtitle, and a value, switch or chevron. */
const ListRow: React.FC<Props> = ({
  title,
  subtitle,
  value,
  icon,
  iconColor,
  leading,
  trailing,
  onPress,
  onLongPress,
  chevron,
  switchValue,
  onSwitchChange,
  destructive,
  disabled,
  loading,
  accessibilityLabel,
  accessibilityRole,
  selected,
  accessibilityHint,
  subtitleLines = 2,
  style,
}) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const hasSwitch = onSwitchChange !== undefined;
  const { scale, pressed, handlers } = usePressFeedback(motion.press.row);
  // At large font sizes a right-hand value would be squeezed to a few
  // characters; move it under the title instead.
  const { fontScale } = useWindowDimensions();
  const stackValue = fontScale >= STACK_VALUE_FONT_SCALE;
  const handlePress = hasSwitch
    ? () => {
        haptics.selection();
        onSwitchChange?.(!switchValue);
      }
    : onPress;
  const showChevron = chevron ?? (!!onPress && !hasSwitch);
  const tint = destructive ? colors.error : (iconColor ?? colors.accent);

  const content = (
    <>
      {leading ??
        (icon ? (
          <View style={[styles.iconBox, { backgroundColor: `${tint}22` }]}>
            <Ionicons name={icon} size={18} color={tint} />
          </View>
        ) : null)}
      <View style={styles.body}>
        <Text
          style={[styles.title, destructive && styles.destructive]}
          numberOfLines={2}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.subtitle} numberOfLines={subtitleLines}>
            {subtitle}
          </Text>
        ) : null}
        {value && stackValue ? (
          <Text style={styles.valueStacked} numberOfLines={3}>
            {value}
          </Text>
        ) : null}
      </View>
      {value && !stackValue ? (
        <Text style={styles.value} numberOfLines={2}>
          {value}
        </Text>
      ) : null}
      {trailing}
      {loading ? <ActivityIndicator color={colors.textMuted} /> : null}
      {hasSwitch ? (
        <Switch
          value={!!switchValue}
          onValueChange={(next) => onSwitchChange?.(next)}
          disabled={disabled}
          hiddenFromAccessibility
        />
      ) : null}
      {showChevron ? (
        <Ionicons name="chevron-forward" size={18} color={colors.textFaint} />
      ) : null}
    </>
  );

  if (!handlePress && !onLongPress) {
    return (
      <View
        style={[styles.row, style]}
        accessible
        accessibilityLabel={accessibilityLabel ?? [title, subtitle, value].filter(Boolean).join(', ')}
      >
        {content}
      </View>
    );
  }

  return (
    <AnimatedPressable
      {...handlers}
      onPress={handlePress}
      onLongPress={onLongPress}
      disabled={disabled || loading}
      accessibilityRole={hasSwitch ? 'switch' : (accessibilityRole ?? 'button')}
      accessibilityState={{
        disabled: !!disabled,
        ...(hasSwitch ? { checked: !!switchValue } : null),
        ...(selected !== undefined ? { selected } : null),
      }}
      accessibilityLabel={accessibilityLabel ?? [title, subtitle, value].filter(Boolean).join(', ')}
      accessibilityHint={accessibilityHint}
      android_ripple={{ color: colors.ripple }}
      style={[
        styles.row,
        pressed && styles.pressed,
        disabled && styles.disabled,
        style,
        { transform: [{ scale }] },
      ]}
    >
      {content}
    </AnimatedPressable>
  );
};

export default React.memo(ListRow);

const useStyles = makeStyles(({ colors, textStyles }) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: layout.rowHeight,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  pressed: { backgroundColor: colors.pressedOverlay },
  disabled: { opacity: 0.45 },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...textStyles.body, fontWeight: '600' },
  destructive: { color: colors.error },
  subtitle: textStyles.footnote,
  value: { ...textStyles.callout, color: colors.textMuted, maxWidth: '45%', textAlign: 'right' },
  valueStacked: { ...textStyles.callout, color: colors.textMuted },
}));
