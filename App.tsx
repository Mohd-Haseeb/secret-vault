import { useMemo, type ReactNode } from 'react';
import {
  createNavigationContainerRef,
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { StatusBar } from 'expo-status-bar';
import { Platform, View } from 'react-native';
import { motion, useReducedMotion } from './src/components/ui/motion';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import BottomOverlays from './src/components/BottomOverlays';
import {
  RemountOnDisplayChange,
  RemountScreensOnDisplayChange,
} from './src/components/app/DisplayRemount';
import { setDiagnosticRouteProvider } from './src/diagnostics/log';
import VaultLockOverlay from './src/components/VaultLockOverlay';
import VaultPasswordPrompt from './src/components/VaultPasswordPrompt';
import PendingSaveSheet from './src/components/app/PendingSaveSheet';
import OnboardingGate from './src/onboarding/OnboardingGate';
import { linking } from './src/navigation/linking';
import { RootStackParamList } from './src/navigation/types';
import { ENTRY_TEMPLATES } from './src/vault/templates';
import VaultListScreen from './src/screens/VaultListScreen';
import { makeStyles, ThemeProvider, useTheme } from './src/theming';
import { useVaultState, VaultProvider } from './src/vault/VaultProvider';

export type { RootStackParamList } from './src/navigation/types';

// Screens other than the vault list load on first visit, so cold start only
// evaluates what the first frame needs (no camera, generator, editor...).
/* eslint-disable @typescript-eslint/no-require-imports */
const loadPasswordGenerator = () => require('./src/screens/PasswordGeneratorScreen').default;
const loadPasswordHealth = () => require('./src/screens/PasswordHealthScreen').default;
const loadBackup = () => require('./src/screens/BackupScreen').default;
const loadDuplicates = () => require('./src/screens/DuplicatesScreen').default;
const loadImport = () => require('./src/screens/ImportScreen').default;
const loadBrowserChanges = () => require('./src/screens/BrowserChangesScreen').default;
const loadTrash = () => require('./src/screens/TrashScreen').default;
const loadTotpScan = () => require('./src/screens/TotpScanScreen').default;
const loadSecretDetail = () => require('./src/screens/SecretDetailScreen').default;
const loadSecretEditor = () => require('./src/screens/SecretEditorScreen').default;
const loadOnboarding = () => require('./src/screens/onboarding/OnboardingScreen').default;
const loadVaultPassword = () => require('./src/screens/VaultPasswordScreen').default;
const loadTotpImport = () => require('./src/screens/TotpImportScreen').default;
const loadMovePhone = () => require('./src/screens/MovePhoneScreen').default;
const loadEmergencySheet = () => require('./src/screens/EmergencySheetScreen').default;
const loadSettings = () => require('./src/screens/SettingsScreen').default;
/* eslint-enable @typescript-eslint/no-require-imports */

const navigationRef = createNavigationContainerRef<RootStackParamList>();

// The diagnostic log notes which screen an error happened on (route name only).
setDiagnosticRouteProvider(() => (navigationRef.isReady() ? navigationRef.getCurrentRoute()?.name : undefined));

const Stack = createNativeStackNavigator<RootStackParamList>();


/**
 * Every screen gets its own opaque background, so a screen sliding in fully
 * covers the one beneath it during transitions.
 */
function ScreenLayout({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.screen}>{children}</View>;
}

function renderScreenLayout({ children }: { children: ReactNode }) {
  return <ScreenLayout>{children}</ScreenLayout>;
}

/**
 * Everything behind the lock overlay. While the vault loads or is locked it
 * is removed from the accessibility tree: `accessibilityViewIsModal` on the
 * overlay only works on iOS, and TalkBack could otherwise read entry names
 * and fields behind the opaque cover.
 */
function LockAwareContent({ children }: { children: ReactNode }) {
  const isLoading = useVaultState((s) => s.isLoading);
  const sessionLocked = useVaultState((s) => s.sessionLocked);
  const covered = isLoading || sessionLocked;
  const styles = useStyles();
  return (
    <View
      style={styles.container}
      collapsable={false}
      importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
      accessibilityElementsHidden={covered}
    >
      {children}
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <VaultProvider>
          <ThemedApp />
        </VaultProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

function ThemedApp() {
  const { colors, textStyles, dark } = useTheme();
  const styles = useStyles();
  const navigationTheme = useMemo(() => {
    const base = dark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: colors.accent,
        // Opaque: a transparent background lets the previous screen show through
        // the incoming one while the push/pop animation runs.
        background: colors.background,
        card: colors.surface,
        text: colors.text,
        border: colors.border,
      },
    };
  }, [colors, dark]);
  const reduceMotion = useReducedMotion();
  // Drill-in screens slide in from the right, tool screens rise from the
  // bottom, and the Onboarding hand-off fades. `none` when the OS asks for it.
  const anim = (a: 'slide_from_right' | 'slide_from_bottom' | 'fade' | 'fade_from_bottom') =>
    reduceMotion ? ('none' as const) : a;
  return (
        <NavigationContainer ref={navigationRef} theme={navigationTheme} linking={linking}>
          <StatusBar style={dark ? 'light' : 'dark'} />
          <View style={styles.container}>
            <LockAwareContent>
              <RemountScreensOnDisplayChange navigationRef={navigationRef}>
                <Stack.Navigator
                  screenLayout={renderScreenLayout}
                  screenOptions={{
                    // On iOS the system draws the Liquid Glass navigation bar;
                    // a custom header background would switch it off.
                    ...(Platform.OS === 'ios'
                      ? { headerTransparent: false }
                      : { headerStyle: { backgroundColor: colors.surface } }),
                    headerTintColor: colors.text,
                    headerTitleStyle: {
                      color: colors.text,
                      fontSize: textStyles.headline.fontSize,
                      fontWeight: textStyles.headline.fontWeight,
                    },
                    headerShadowVisible: false,
                    contentStyle: { backgroundColor: colors.background },
                    animation: anim('slide_from_right'),
                    animationDuration: motion.duration.screen,
                    // Screens under the top one stop re-rendering on store changes
                    // (the vault list recomputes search, sort and grouping on every
                    // `entries` change) and catch up when they're focused again.
                    freezeOnBlur: true,
                  }}
                >
                  <Stack.Screen
                    name="VaultList"
                    component={VaultListScreen}
                    options={{
                      title: 'Vault',
                      // Reached by reset from Onboarding: fade instead of sliding.
                      animation: anim('fade'),
                      headerLargeTitle: Platform.OS === 'ios',
                      headerLargeTitleShadowVisible: false,
                      headerLargeTitleStyle: {
                        color: colors.text,
                        fontSize: textStyles.largeTitle.fontSize,
                        fontWeight: textStyles.largeTitle.fontWeight,
                      },
                    }}
                  />
                  <Stack.Screen
                    name="SecretDetail"
                    getComponent={loadSecretDetail}
                    // Not frozen: its lockVersion effect must clear revealed
                    // values at lock time even while the editor is on top.
                    options={{ title: 'Secret', freezeOnBlur: false }}
                  />
                  <Stack.Screen
                    name="SecretEditor"
                    getComponent={loadSecretEditor}
                    options={({ route }) => ({
                      // Not frozen: clears a shown/generated password on lock
                      // while the 2FA scanner is on top.
                      freezeOnBlur: false,
                      title: route.params?.draft?.id
                        ? 'Edit'
                        : `New ${
                            ENTRY_TEMPLATES[route.params?.draft?.kind ?? route.params?.kind ?? 'login']
                              .title
                          }`,
                    })}
                  />
                  <Stack.Screen
                    name="Settings"
                    getComponent={loadSettings}
                    options={{ title: 'Settings' }}
                  />
                  <Stack.Screen
                    name="TotpScan"
                    getComponent={loadTotpScan}
                    options={{
                      title: 'Scan 2FA QR code',
                      animation: anim('slide_from_bottom'),
                      ...(Platform.OS === 'ios' ? { presentation: 'modal' as const } : null),
                    }}
                  />
                  <Stack.Screen
                    name="TotpImport"
                    getComponent={loadTotpImport}
                    // Not frozen: drops the scanned accounts on lock.
                    options={{ title: 'Import 2FA codes', freezeOnBlur: false }}
                  />
                  <Stack.Screen
                    name="VaultPassword"
                    getComponent={loadVaultPassword}
                    // Not frozen: clears typed passwords on lock.
                    options={{ title: 'Vault password', freezeOnBlur: false }}
                  />
                  <Stack.Screen
                    name="MovePhone"
                    getComponent={loadMovePhone}
                    // Not frozen: drops the transfer code on lock.
                    options={{ title: 'Move to a new phone', freezeOnBlur: false }}
                  />
                  <Stack.Screen
                    name="EmergencySheet"
                    getComponent={loadEmergencySheet}
                    options={{ title: 'Emergency sheet' }}
                  />
                  <Stack.Screen
                    name="PasswordGenerator"
                    getComponent={loadPasswordGenerator}
                    options={{ title: 'Generator', animation: anim('slide_from_bottom') }}
                  />
                  <Stack.Screen
                    name="PasswordHealth"
                    getComponent={loadPasswordHealth}
                    options={{ title: 'Password health' }}
                  />
                  <Stack.Screen
                    name="Duplicates"
                    getComponent={loadDuplicates}
                    options={{ title: 'Duplicate logins' }}
                  />
                  <Stack.Screen
                    name="Backup"
                    getComponent={loadBackup}
                    // Not frozen: clears typed backup passwords on lock.
                    options={{ title: 'Backup & restore', freezeOnBlur: false }}
                  />
                  <Stack.Screen
                    name="Import"
                    getComponent={loadImport}
                    // Not frozen: drops its preview state on lock.
                    options={{
                      title: 'Import passwords',
                      animation: anim('fade_from_bottom'),
                      freezeOnBlur: false,
                    }}
                  />
                  <Stack.Screen
                    name="BrowserChanges"
                    getComponent={loadBrowserChanges}
                    // Not frozen: clears a typed backup password on lock.
                    options={{ title: 'Changes from Chrome', freezeOnBlur: false }}
                  />
                  <Stack.Screen
                    name="Trash"
                    getComponent={loadTrash}
                    options={{ title: 'Recently deleted' }}
                  />
                  <Stack.Screen
                    name="Onboarding"
                    getComponent={loadOnboarding}
                    options={{ headerShown: false, gestureEnabled: false, animation: anim('fade') }}
                  />
                </Stack.Navigator>
              </RemountScreensOnDisplayChange>
              <OnboardingGate navigationRef={navigationRef} />
              <BottomOverlays navigationRef={navigationRef} />
              <PendingSaveSheet navigationRef={navigationRef} />
              <VaultPasswordPrompt />
            </LockAwareContent>
            {/* Outside LockAwareContent so it stays reachable by screen readers. */}
            <RemountOnDisplayChange>
              <VaultLockOverlay />
            </RemountOnDisplayChange>
          </View>
        </NavigationContainer>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
}));
