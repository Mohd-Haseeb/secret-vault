import { NavigationContext } from '@react-navigation/native';
import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { radii } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { useVaultState } from '../../vault/VaultProvider';
import { dur, motion, useReducedMotion } from './motion';

/** Drag further than this (dp) or faster than this (dp/ms) to dismiss. */
const DISMISS_DISTANCE = 100;
const DISMISS_VELOCITY = 0.9;

type Props = {
  visible: boolean;
  onClose: () => void;
  title?: string;
  /** Optional line under the title. */
  subtitle?: string;
  children: React.ReactNode;
  /** Pinned under the scrolling content (e.g. Apply / Reset buttons). */
  footer?: React.ReactNode;
};

/**
 * Bottom sheet (modal). Tap outside or press Back to close. Content scrolls
 * when taller than ~85% of the screen. Closes itself when the vault locks.
 */
const Sheet: React.FC<Props> = ({ visible, onClose, title, subtitle, children, footer }) => {
  const { textStyles } = useTheme();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const { height: windowHeight } = useWindowDimensions();
  // A Modal is its own window and would draw above the lock overlay, so a
  // sheet never stays open (or reopens on unlock) once the vault locks.
  const sessionLocked = useVaultState((s) => s.sessionLocked);
  useEffect(() => {
    if (sessionLocked && visible) onClose();
  }, [sessionLocked, visible, onClose]);

  // `mounted` keeps the Modal alive while the exit animation plays.
  const [mounted, setMounted] = useState(visible && !sessionLocked);
  // One value drives everything: 0 = fully open, windowHeight = off-screen.
  const ty = useRef(new Animated.Value(windowHeight)).current;
  const heightRef = useRef(windowHeight);
  heightRef.current = windowHeight;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;

  // A sheet belongs to its screen. When another screen is pushed on top (a
  // deep link, a shortcut, an action that navigates), hide the Modal at once
  // so it can't cover the new screen; screens may also be frozen while blurred
  // (freezeOnBlur), and a frozen screen can't react to a later lock.
  const navigation = useContext(NavigationContext);
  const [blurred, setBlurred] = useState(false);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  useEffect(() => {
    if (!navigation) return undefined;
    const offBlur = navigation.addListener('blur', () => {
      setBlurred(true);
      if (visibleRef.current) onCloseRef.current();
    });
    const offFocus = navigation.addListener('focus', () => setBlurred(false));
    return () => {
      offBlur();
      offFocus();
    };
  }, [navigation]);
  const hidden = sessionLocked || blurred;

  const keyboardShown = useKeyboardShown(visible && !hidden);

  useEffect(() => {
    if (hidden) {
      // SECURITY: no exit animation; the Modal must vanish at once.
      ty.stopAnimation();
      ty.setValue(heightRef.current);
      setMounted(false);
      return;
    }
    if (visible) {
      setMounted(true);
      ty.stopAnimation();
      if (reduced) {
        ty.setValue(0);
        return;
      }
      ty.setValue(heightRef.current);
      Animated.spring(ty, {
        toValue: 0,
        ...motion.spring,
        overshootClamping: true,
        useNativeDriver: true,
      }).start();
      return;
    }
    ty.stopAnimation();
    Animated.timing(ty, {
      toValue: heightRef.current,
      duration: dur(motion.duration.exit, reduced),
      easing: motion.easing.accelerate,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setMounted(false);
    });
  }, [visible, hidden, reduced, ty]);

  // Drag the handle / title area down to dismiss.
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_e, g) => g.dy > 4 && Math.abs(g.dy) > Math.abs(g.dx),
        onPanResponderMove: (_e, g) => ty.setValue(Math.max(0, g.dy)),
        onPanResponderRelease: (_e, g) => {
          if (g.dy > DISMISS_DISTANCE || g.vy > DISMISS_VELOCITY) {
            onCloseRef.current();
            return;
          }
          if (reducedRef.current) {
            ty.setValue(0);
            return;
          }
          Animated.spring(ty, {
            toValue: 0,
            ...motion.spring,
            overshootClamping: true,
            useNativeDriver: true,
          }).start();
        },
        onPanResponderTerminate: () => {
          if (reducedRef.current) {
            ty.setValue(0);
            return;
          }
          Animated.spring(ty, {
            toValue: 0,
            ...motion.spring,
            overshootClamping: true,
            useNativeDriver: true,
          }).start();
        },
      }),
    [ty],
  );

  const backdropOpacity = ty.interpolate({
    inputRange: [0, windowHeight * 0.6],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });

  return (
    <Modal
      visible={mounted && !hidden}
      transparent
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      {/* Padding on both platforms: the Modal is edge-to-edge on Android, so
          its window doesn't resize for the keyboard. If a device does resize
          it, KeyboardAvoidingView re-measures and the padding drops to 0, so
          the sheet is never lifted twice. */}
      <KeyboardAvoidingView behavior="padding" style={styles.flex}>
        <Animated.View style={[styles.backdrop, { opacity: backdropOpacity }]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close"
          />
        </Animated.View>
        <Animated.View
          style={[
            styles.sheet,
            {
              // The keyboard already covers the navigation bar area.
              paddingBottom: keyboardShown ? 16 : Math.max(insets.bottom, 16) + 8,
              transform: [{ translateY: ty }],
            },
          ]}
        >
          <View {...pan.panHandlers} style={styles.dragZone}>
            <View style={styles.handle} />
            {title ? (
              <View style={styles.header}>
                <Text style={textStyles.title} accessibilityRole="header">
                  {title}
                </Text>
                {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
              </View>
            ) : null}
          </View>
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            bounces={false}
          >
            {children}
          </ScrollView>
          {footer ? <View style={styles.footer}>{footer}</View> : null}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

/** Whether the software keyboard is up; only listens while `active`. */
function useKeyboardShown(active: boolean): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) {
      setShown(false);
      return undefined;
    }
    setShown(Keyboard.isVisible());
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const show = Keyboard.addListener(showEvent, () => setShown(true));
    const hide = Keyboard.addListener(hideEvent, () => setShown(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, [active]);
  return shown;
}

export default Sheet;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  flex: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: colors.scrim },
  sheet: {
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
    maxHeight: '88%',
    backgroundColor: colors.surface,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    paddingTop: 0,
  },
  dragZone: { paddingTop: 8 },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
    marginBottom: 8,
  },
  header: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 12, gap: 4 },
  subtitle: textStyles.subhead,
  scroll: { flexGrow: 0 },
  content: { paddingHorizontal: 16, paddingBottom: 8 },
  footer: { paddingHorizontal: 16, paddingTop: 12, gap: 10 },
}));
