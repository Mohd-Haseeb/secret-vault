import type { NavigationContainerRefWithCurrent } from '@react-navigation/native';
import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Pressable, Text } from 'react-native';
import type { RootStackParamList } from '../navigation/types';
import { radii } from '../theme';
import type { ThemeColors } from '../theme';
import { makeStyles, useTheme } from '../theming';
import { StatusMessage } from '../types';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';
import GlassSurface from './GlassSurface';
import { dur, motion, useReducedMotion } from './ui/motion';

function toneStyleFor(colors: ThemeColors) {
  return {
  success: { fg: colors.success, icon: 'checkmark-circle' },
  error: { fg: colors.error, icon: 'alert-circle' },
  info: { fg: colors.info, icon: 'information-circle' },
  } as const;
}

type Props = {
  /** Needed for the "View" action on toasts that point at an entry. */
  navigationRef?: NavigationContainerRefWithCurrent<RootStackParamList>;
};

const StatusToast: React.FC<Props> = ({ navigationRef }) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const { clearStatusMessage } = useVaultActions();
  const statusMessage = useVaultState((s) => s.statusMessage);
  const [shown, setShown] = useState<StatusMessage | null>(statusMessage);
  const progress = useRef(new Animated.Value(0)).current;
  const reduced = useReducedMotion();

  useEffect(() => {
    if (statusMessage) {
      setShown(statusMessage);
      // The only announcement on both platforms (no live region below, or
      // TalkBack would read every toast twice).
      AccessibilityInfo.announceForAccessibility(statusMessage.text);
      Animated.timing(progress, {
        toValue: 1,
        duration: dur(motion.duration.medium, reduced),
        easing: motion.easing.decelerate,
        useNativeDriver: true,
      }).start();
      const timer = setTimeout(
        clearStatusMessage,
        statusMessage.tone === 'error' ? 6000 : statusMessage.entryId ? 5500 : 3500,
      );
      return () => clearTimeout(timer);
    }
    Animated.timing(progress, {
      toValue: 0,
      duration: dur(motion.duration.exit, reduced),
      easing: motion.easing.accelerate,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setShown(null);
    });
    return undefined;
  }, [statusMessage, clearStatusMessage, progress, reduced]);

  if (!shown) return null;
  const tone = toneStyleFor(colors)[shown.tone];
  const entryId = shown.entryId;
  const canView = !!entryId && !!navigationRef;
  // The lock overlay sits above the navigator, so a locked vault still has to unlock first.
  const view = () => {
    clearStatusMessage();
    if (entryId && navigationRef?.isReady()) {
      navigationRef.navigate('SecretDetail', { secretID: entryId });
    }
  };

  return (
    <Animated.View
      style={{
        opacity: progress,
        transform: [
          { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [-motion.offset, 0] }) },
        ],
      }}
    >
      <GlassSurface solid style={styles.toast} tintColor={colors.glassTint}>
        <Pressable
          style={styles.message}
          onPress={clearStatusMessage}
          accessibilityRole="alert"
          accessibilityLabel={shown.text}
          accessibilityHint="Tap to dismiss"
        >
          <Ionicons name={tone.icon} size={20} color={tone.fg} />
          <Text style={[styles.text, { color: colors.text }]}>{shown.text}</Text>
        </Pressable>
        {canView ? (
          <Pressable
            style={styles.actionButton}
            onPress={view}
            accessibilityRole="button"
            accessibilityLabel="View entry"
          >
            <Text style={[styles.action, { color: colors.accent }]}>View</Text>
          </Pressable>
        ) : null}
      </GlassSurface>
    </Animated.View>
  );
};

export default StatusToast;

const useStyles = makeStyles(({ textStyles }) => ({
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: radii.md,
    paddingLeft: 14,
    paddingRight: 4,
    minHeight: 48,
  },
  message: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12 },
  actionButton: { minWidth: 48, minHeight: 48, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center' },
  text: { ...textStyles.callout, flex: 1, fontWeight: '600' },
  action: { ...textStyles.callout, fontWeight: '700' },
}));
