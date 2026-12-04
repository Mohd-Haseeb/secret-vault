import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Pressable, Text } from 'react-native';
import { MIN_TOUCH, radii } from '../theme';
import { makeStyles, useTheme } from '../theming';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';
import GlassSurface from './GlassSurface';
import { dur, motion, useReducedMotion } from './ui/motion';

const UndoBanner: React.FC = () => {
  const { colors } = useTheme();
  const styles = useStyles();
  const { undoDelete } = useVaultActions();
  const hasPendingUndo = useVaultState((s) => s.hasPendingUndo);
  const undoLabel = useVaultState((s) => s.undoLabel);
  // Keep the name while the banner animates out (the label is cleared first).
  const [shownLabel, setShownLabel] = useState(undoLabel);
  if (undoLabel !== null && undoLabel !== shownLabel) setShownLabel(undoLabel);

  const reduced = useReducedMotion();
  const progress = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(hasPendingUndo);

  // The only announcement for a delete (the provider shows no toast for it).
  useEffect(() => {
    if (undoLabel) {
      AccessibilityInfo.announceForAccessibility(
        `Deleted “${undoLabel}”. Undo button available at the bottom of the screen.`,
      );
    }
  }, [undoLabel]);

  useEffect(() => {
    if (hasPendingUndo) {
      setMounted(true);
      Animated.timing(progress, {
        toValue: 1,
        duration: dur(motion.duration.medium, reduced),
        easing: motion.easing.decelerate,
        useNativeDriver: true,
      }).start();
      return;
    }
    Animated.timing(progress, {
      toValue: 0,
      duration: dur(motion.duration.exit, reduced),
      easing: motion.easing.accelerate,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setMounted(false);
    });
  }, [hasPendingUndo, progress, reduced]);

  if (!mounted && !hasPendingUndo) {
    return null;
  }

  return (
    <Animated.View
      style={{
        opacity: progress,
        transform: [
          { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [motion.offset * 1.5, 0] }) },
        ],
      }}
    >
    <GlassSurface solid style={styles.container} tintColor={colors.glassTint}>
      <Text style={styles.text} numberOfLines={1}>
        {shownLabel ? `Deleted “${shownLabel}”` : 'Deleted'}
      </Text>
      <Pressable
        style={styles.button}
        // Visually compact, but the touch target reaches 48 dp.
        hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
        onPress={undoDelete}
        accessibilityRole="button"
        accessibilityLabel={shownLabel ? `Undo delete of ${shownLabel}` : 'Undo delete'}
      >
        <Text style={styles.buttonText}>Undo</Text>
      </Pressable>
    </GlassSurface>
    </Animated.View>
  );
};

export default UndoBanner;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  container: {
    borderRadius: radii.md,
    paddingHorizontal: 16,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  text: { ...textStyles.callout, color: colors.text, fontWeight: '600', flexShrink: 1, marginRight: 12 },
  button: {
    backgroundColor: colors.accent,
    borderRadius: radii.pill,
    paddingHorizontal: 16,
    minHeight: MIN_TOUCH - 8,
    justifyContent: 'center',
  },
  buttonText: { ...textStyles.labelSmall, color: colors.onAccent },
}));
