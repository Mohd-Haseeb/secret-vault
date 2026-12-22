import { NavigationContainerRefWithCurrent, StackActions } from '@react-navigation/native';
import React, { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { RootStackParamList } from '../../navigation/types';
import { monoFont, radii } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { useVaultActions, useVaultState } from '../../vault/VaultProvider';
import Monogram from '../Monogram';
import { Button, haptics, Sheet, useConfirm } from '../ui';

type Props = { navigationRef: NavigationContainerRefWithCurrent<RootStackParamList> };

/** Screens where a popup would interrupt typing, a scan or a file flow; the sheet waits. */
export const PENDING_SAVE_HOLD_ROUTES: readonly string[] = [
  'SecretEditor',
  'Backup',
  'Import',
  'BrowserChanges',
  'TotpScan',
  'TotpImport',
  'MovePhone',
  'VaultPassword',
  'Onboarding',
];

const currentRouteName = (ref: Props['navigationRef']): string | undefined =>
  ref.isReady() ? ref.getCurrentRoute()?.name : undefined;

/** Same width for every password: the dots never hint at its length. */
const HIDDEN_PASSWORD = '•'.repeat(12);

/**
 * Offers the oldest autofill pending save as a bottom sheet. Rendered once in
 * App.tsx; unmounts (no close animation) as soon as the vault locks.
 *
 * "Not now" only hides it until the app restarts or the user taps Review in the
 * Autofill-off dialog (it stays waiting); "Don't
 * save" deletes the captured login for good, after a confirmation. The sheet
 * never holds the password: it is read from the native store when the user
 * saves or applies it.
 */
const PendingSaveSheet: React.FC<Props> = ({ navigationRef }) => {
  const { textStyles } = useTheme();
  const styles = useStyles();
  const { findPendingSaveMatch, applyPendingSaveToEntry, dismissPendingSave, draftFromPendingSave } = useVaultActions();
  const sessionLocked = useVaultState((s) => s.sessionLocked);
  const pendingSaves = useVaultState((s) => s.pendingSaves);
  const hasPendingUndo = useVaultState((s) => s.hasPendingUndo);
  const reviewRequest = useVaultState((s) => s.pendingReviewRequest);
  const [snoozed, setSnoozed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const [routeName, setRouteName] = useState(() => currentRouteName(navigationRef));
  useEffect(() => {
    setRouteName(currentRouteName(navigationRef));
    const update = () => setRouteName(currentRouteName(navigationRef));
    const unsubState = navigationRef.addListener('state', update);
    return unsubState;
  }, [navigationRef]);

  // "Review" from the Autofill-off dialog: forget what was snoozed so the sheet shows again.
  const lastReviewRequest = useRef(reviewRequest);
  useEffect(() => {
    if (lastReviewRequest.current !== reviewRequest) {
      lastReviewRequest.current = reviewRequest;
      setSnoozed([]);
    }
  }, [reviewRequest]);

  const visible = pendingSaves.filter((p) => !snoozed.includes(p.id));
  const current = visible[0];
  if (sessionLocked || !current) return null;
  // A modal would cover the Undo banner of a delete a moment ago.
  if (hasPendingUndo) return null;
  // Not over typing, a scan or a file flow (the list above).
  if (routeName && PENDING_SAVE_HOLD_ROUTES.includes(routeName)) return null;

  const match = findPendingSaveMatch(current.id);
  const snooze = () => setSnoozed((s) => [...s, current.id]);

  const update = async () => {
    if (!match || busy) return;
    setBusy(true);
    try {
      if (await applyPendingSaveToEntry(current.id, match.id)) haptics.success();
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (busy) return;
    const id = current.id;
    setBusy(true);
    let draft;
    try {
      draft = await draftFromPendingSave(id);
    } finally {
      setBusy(false);
    }
    if (!draft) return;
    if (navigationRef.isReady()) {
      // Not snoozed: the sheet is held while the editor is open and shows again when the
      // user backs out without saving (a saved or discarded login is gone from the list).
      // Push, never navigate: navigating while an editor is open would replace
      // its params and silently throw away the user's unsaved edits.
      navigationRef.dispatch(StackActions.push('SecretEditor', { draft, pendingSaveId: id }));
    }
  };

  const discard = () => {
    const { id, displayName } = current;
    confirm({
      title: 'Don’t save this login?',
      message: `The login you used for ${displayName} will be deleted from Secret Vault’s waiting list. This can’t be undone.`,
      confirmText: 'Don’t save',
      destructive: true,
      onConfirm: () => {
        haptics.light();
        void dismissPendingSave(id);
      },
    });
  };

  const more = visible.length - 1;

  return (
    <Sheet
      visible
      onClose={snooze}
      title={match ? 'Update password?' : 'Save this login?'}
      subtitle={
        match
          ? `You signed in to ${current.displayName} with a new password for “${match.label}”.`
          : `You signed in to ${current.displayName}. Keep the login in Secret Vault?`
      }
      footer={
        match ? (
          <>
            <Button title="Update password" onPress={() => void update()} loading={busy} size="lg" fullWidth />
            <View style={styles.row}>
              <Button
                title="Not now"
                variant="secondary"
                onPress={snooze}
                disabled={busy}
                style={styles.flex}
                accessibilityHint="Keeps the new password waiting; you’ll be asked again later."
              />
              <Button
                title="Don’t update"
                variant="secondary"
                onPress={discard}
                disabled={busy}
                style={styles.flex}
                accessibilityHint="Deletes the captured password after you confirm."
              />
            </View>
          </>
        ) : (
          <>
            <Button title="Save" icon="add" onPress={() => void save()} loading={busy} size="lg" fullWidth />
            <View style={styles.row}>
              <Button
                title="Not now"
                variant="secondary"
                onPress={snooze}
                disabled={busy}
                style={styles.flex}
                accessibilityHint="Keeps the login waiting; you’ll be asked again later."
              />
              <Button
                title="Don’t save"
                variant="secondary"
                onPress={discard}
                disabled={busy}
                style={styles.flex}
                accessibilityHint="Deletes the captured login after you confirm."
              />
            </View>
          </>
        )
      }
    >
      <View style={styles.card} accessible accessibilityLabel={`${current.displayName}, ${current.username || 'no username'}, password hidden`}>
        <Monogram label={current.displayName} size={44} />
        <View style={styles.body}>
          <Text style={styles.rowTitle} numberOfLines={1}>
            {current.displayName}
          </Text>
          <Text style={textStyles.footnote} numberOfLines={1}>
            {current.username || 'No username'}
          </Text>
          <Text style={styles.dots} numberOfLines={1}>
            {HIDDEN_PASSWORD}
          </Text>
        </View>
      </View>
      {more > 0 ? (
        <Text style={styles.more}>
          {more} more login{more === 1 ? '' : 's'} waiting after this one.
        </Text>
      ) : null}
    </Sheet>
  );
};

export default PendingSaveSheet;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 14,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceRaised,
  },
  body: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { ...textStyles.body, fontWeight: '600' },
  dots: { ...textStyles.subhead, fontFamily: monoFont, letterSpacing: 2 },
  more: { ...textStyles.footnote, marginTop: 12, paddingHorizontal: 4 },
  row: { flexDirection: 'row', gap: 10 },
  flex: { flex: 1 },
}));
