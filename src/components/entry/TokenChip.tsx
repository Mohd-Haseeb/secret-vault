import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import { Pressable, Text } from 'react-native';
import { radii } from '../../theme';
import { makeStyles, useTheme } from '../../theming';

type Props = {
  label: string;
  onPress: () => void;
  /** 'token' = an added value with a remove (x) glyph; 'suggestion' = tap to add. */
  variant: 'token' | 'suggestion';
  accessibilityLabel: string;
};

/** Pill used for added tags (tap to remove) and folder/tag suggestions (tap to use). 48 dp touch target. */
const TokenChip: React.FC<Props> = ({ label, onPress, variant, accessibilityLabel }) => {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
  <Pressable
    onPress={onPress}
    accessibilityRole="button"
    accessibilityLabel={accessibilityLabel}
    hitSlop={{ top: 4, bottom: 4 }}
    style={({ pressed }) => [
      styles.chip,
      variant === 'token' ? styles.token : styles.suggestion,
      pressed && styles.pressed,
    ]}
  >
    {variant === 'suggestion' ? <Ionicons name="add" size={16} color={colors.textMuted} /> : null}
    <Text style={variant === 'token' ? styles.tokenText : styles.suggestionText} numberOfLines={1}>
      {label}
    </Text>
    {variant === 'token' ? <Ionicons name="close" size={16} color={colors.textSoft} /> : null}
  </Pressable>
  );
};

export default React.memo(TokenChip);

const useStyles = makeStyles(({ colors, textStyles }) => ({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 40,
    maxWidth: '100%',
    paddingHorizontal: 12,
    borderRadius: radii.pill,
    borderWidth: 1,
  },
  token: { backgroundColor: colors.surfaceRaised, borderColor: colors.outline },
  suggestion: { backgroundColor: 'transparent', borderColor: colors.outline, borderStyle: 'dashed' },
  pressed: { opacity: 0.75 },
  tokenText: { ...textStyles.callout, color: colors.text, flexShrink: 1 },
  suggestionText: { ...textStyles.callout, color: colors.textMuted, flexShrink: 1 },
}));
