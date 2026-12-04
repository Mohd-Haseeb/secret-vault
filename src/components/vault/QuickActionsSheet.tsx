import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useState } from 'react';
import { Linking, Platform } from 'react-native';
import { SecretDraft, SecretSummary } from '../../types';
import { ENTRY_TEMPLATES, resolveEntryKind } from '../../vault/templates';
import { useVaultActions } from '../../vault/VaultProvider';
import { isAppPackage } from '../entry/sites';
import { haptics, ListRow, Section, Sheet, useConfirm } from '../ui';
import { entrySubtitle } from './EntryRow';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

type Props = {
  /** The long-pressed entry; null hides the sheet. */
  entry: SecretSummary | null;
  onClose: () => void;
  /** Opens the editor with a loaded draft. */
  onEdit: (draft: SecretDraft) => void;
  /** Starts multi-select batch mode with this entry selected. */
  onSelectMultiple?: (id: string) => void;
  /** Wi-Fi entries: opens the entry's QR code ("Share network"). Hidden when omitted. */
  onShowWifiQr?: (id: string) => void;
};

/** The first web domain of an entry (app package names can't be opened in a browser). */
export function firstWebsite(entry: Pick<SecretSummary, 'websites'>): string | null {
  return (entry.websites ?? []).find((site) => !!site && !isAppPackage(site)) ?? null;
}

/**
 * Long-press actions for a vault row. Every secret action goes through the
 * same auth-gated vault calls as the detail screen.
 */
/** Slightly longer than the Modal's slide-out. */
const IOS_SHEET_DISMISS_MS = 350;

const QuickActionsSheet: React.FC<Props> = ({ entry, onClose, onEdit, onSelectMultiple, onShowWifiQr }) => {
  const confirm = useConfirm();
  const { showStatusMessage, copySecret, copyUsername, copyTotpCode, togglePinned, deleteSecret, loadDraftForEditing } = useVaultActions();

  // Keep showing the last entry while the sheet slides away.
  const [shown, setShown] = useState<SecretSummary | null>(entry);
  if (entry && entry !== shown) setShown(entry);
  const current = entry ?? shown;
  if (!current) return null;

  const kind = resolveEntryKind(current);
  const template = ENTRY_TEMPLATES[kind];
  const website = kind === 'passkey' ? null : firstWebsite(current);

  /** Closes the sheet first so auth prompts and alerts are not stacked on it. */
  const run = (action: () => Promise<unknown> | void) => () => {
    onClose();
    // iOS drops an Alert presented while a Modal is still sliding away; wait
    // for the sheet's close animation there.
    if (Platform.OS === 'ios') {
      setTimeout(() => void action(), IOS_SHEET_DISMISS_MS);
    } else {
      void action();
    }
  };

  const copied = (ok: boolean) => {
    if (ok) haptics.success();
  };

  const confirmDelete = () => {
    haptics.warning();
    confirm({
      // Short title: Android shows alert titles on one line.
      title: 'Delete this entry?',
      message: 'It will be moved to Recently deleted for 30 days.',
      confirmText: 'Delete',
      destructive: true,
      onConfirm: () => void deleteSecret(current.id),
    });
  };

  const rows: React.ReactElement[] = [];
  if (current.username) {
    rows.push(
      <ListRow
        key="username"
        title="Copy username"
        subtitle={current.username}
        subtitleLines={1}
        icon="person-outline"
        chevron={false}
        onPress={run(async () => copied(await copyUsername(current.id)))}
      />,
    );
  }
  if (current.kind !== 'passkey' && !current.codeOnly) {
    rows.push(
      <ListRow
        key="secret"
        title={`Copy ${template.primaryLabel.toLowerCase()}`}
        icon="copy-outline"
        chevron={false}
        onPress={run(async () => copied(await copySecret(current.id)))}
      />,
    );
  }
  if (current.hasTotp) {
    rows.push(
      <ListRow
        key="totp"
        title="Copy 2FA code"
        icon="shield-checkmark-outline"
        chevron={false}
        onPress={run(async () => copied(await copyTotpCode(current.id)))}
      />,
    );
  }
  if (website) {
    rows.push(
      <ListRow
        key="website"
        title="Open website"
        subtitle={website}
        subtitleLines={1}
        icon="open-outline"
        chevron={false}
        accessibilityLabel={`Open ${website}`}
        accessibilityHint="Opens the website in your browser"
        onPress={run(() => Linking.openURL(`https://${website}`).catch(() =>
            showStatusMessage({ tone: 'error', text: 'Couldn’t open that website.' }),
          ))}
      />,
    );
  }
  if (kind === 'wifi' && onShowWifiQr) {
    rows.push(
      <ListRow
        key="wifiQr"
        title="Show Wi-Fi QR code"
        icon="qr-code-outline"
        chevron={false}
        onPress={run(() => onShowWifiQr(current.id))}
      />,
    );
  }

  return (
    <Sheet
      visible={!!entry}
      onClose={onClose}
      title={current.label}
      subtitle={entrySubtitle(current)}
    >
      <Section>{rows}</Section>
      <Section style={{ marginBottom: 0 }}>
        {onSelectMultiple ? (
          <ListRow
            title="Select multiple"
            icon="checkmark-circle-outline"
            chevron={false}
            onPress={() => {
              haptics.selection();
              onClose();
              onSelectMultiple(current.id);
            }}
          />
        ) : null}
        <ListRow
          title={current.pinned ? 'Unpin' : 'Pin to top'}
          icon={(current.pinned ? 'pin' : 'pin-outline') as IconName}
          chevron={false}
          onPress={run(async () => {
            haptics.selection();
            await togglePinned(current);
          })}
        />
        <ListRow
          title="Edit"
          icon="create-outline"
          chevron={false}
          onPress={run(async () => {
            const draft = await loadDraftForEditing(current);
            if (draft) onEdit(draft);
          })}
        />
        <ListRow
          title="Delete"
          icon="trash-outline"
          destructive
          chevron={false}
          onPress={run(confirmDelete)}
        />
      </Section>
    </Sheet>
  );
};

export default QuickActionsSheet;
