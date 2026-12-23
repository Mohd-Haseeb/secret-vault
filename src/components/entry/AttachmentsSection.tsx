import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import React, { useEffect, useRef, useState } from 'react';
import { Image, Modal, Platform, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { discardOpenedAttachment } from '../../storage/attachmentCleanup';
import { layout } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import type { AttachmentMeta } from '../../types';
import { HAS_PHOTO_PICKER, pickPhoto } from '../../utils/pickPhoto';
import {
  formatFileSize,
  MAX_ATTACHMENT_BYTES,
  MAX_VAULT_ATTACHMENT_BYTES,
} from '../../vault/attachmentLimits';
import { useVaultActions, useVaultState } from '../../vault/VaultProvider';
import IconButton from '../IconButton';
import { Button, haptics, ListRow, Section, useConfirm } from '../ui';

type Props = {
  entryId: string;
  files: AttachmentMeta[] | undefined;
  /** The screen is in front; a covered screen keeps no decrypted file on show. */
  focused: boolean;
};

const ADDING = '__add';
const ADDING_PHOTO = '__addPhoto';
/** iOS can't close the viewer once a share sheet is open on top of it, so it closes first. */
const IOS_VIEWER_DISMISS_MS = 350;

const isImage = (file: AttachmentMeta) => file.mime.startsWith('image/');

function iconFor(file: AttachmentMeta) {
  if (isImage(file)) return 'image-outline' as const;
  return file.mime === 'application/pdf' ? ('document-text-outline' as const) : ('document-outline' as const);
}

/**
 * Files attached to an entry: add, open (images in the app, anything else in an app the user
 * picks) and remove. Opening decrypts to a temporary copy, deleted on lock and on launch.
 */
const AttachmentsSection: React.FC<Props> = ({ entryId, files, focused }) => {
  const styles = useStyles();
  const { colors, textStyles } = useTheme();
  const insets = useSafeAreaInsets();
  const confirm = useConfirm();
  const { addAttachment, openAttachment, removeAttachment, noteLeavingApp, showStatusMessage } =
    useVaultActions();
  const lockVersion = useVaultState((s) => s.lockVersion);
  const sessionLocked = useVaultState((s) => s.sessionLocked);

  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const [viewer, setViewer] = useState<{ uri: string; file: AttachmentMeta } | null>(null);
  const latest = useRef({ lockVersion, focused, mounted: true });
  latest.current = { lockVersion, focused, mounted: latest.current.mounted };

  const closeViewer = () => {
    if (!viewer) return;
    void discardOpenedAttachment(viewer.uri);
    setViewer(null);
  };
  useEffect(closeViewer, [lockVersion, focused]);
  const viewerUri = useRef<string | null>(null);
  viewerUri.current = viewer?.uri ?? null;
  useEffect(() => {
    latest.current.mounted = true;
    return () => {
      latest.current.mounted = false;
      if (viewerUri.current) void discardOpenedAttachment(viewerUri.current);
    };
  }, []);

  /** One action at a time: no double prompts or pickers. */
  const run = async (key: string, work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key);
    try {
      await work();
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };

  const add = () =>
    run(ADDING, async () => {
      noteLeavingApp();
      let asset: DocumentPicker.DocumentPickerAsset | undefined;
      try {
        const result = await DocumentPicker.getDocumentAsync({
          type: '*/*',
          copyToCacheDirectory: true,
        });
        asset = result.canceled ? undefined : result.assets[0];
      } catch {
        showStatusMessage({ tone: 'error', text: 'Couldn’t open the file picker.' });
      }
      if (!asset) return;
      const added = await addAttachment(entryId, {
        uri: asset.uri,
        name: asset.name,
        mime: asset.mimeType,
      });
      if (added) haptics.success();
    });

  const addPhoto = () =>
    run(ADDING_PHOTO, async () => {
      let photo: Awaited<ReturnType<typeof pickPhoto>> = null;
      try {
        photo = await pickPhoto();
      } catch {
        showStatusMessage({ tone: 'error', text: 'Couldn’t open your photos.' });
      }
      if (photo && (await addAttachment(entryId, photo))) haptics.success();
    });

  /** Decrypts the file, unless the vault locked or the screen was left meanwhile. */
  const decrypt = async (file: AttachmentMeta): Promise<string | null> => {
    const version = latest.current.lockVersion;
    const uri = await openAttachment(entryId, file.id);
    if (!uri) return null;
    const { lockVersion: now, focused: inFront, mounted } = latest.current;
    if (now !== version || !inFront || !mounted) {
      void discardOpenedAttachment(uri);
      return null;
    }
    return uri;
  };

  const openWith = (file: AttachmentMeta, openedUri?: string) =>
    confirm({
      title: 'Open with another app?',
      message: 'The app you choose gets its own copy, which Secret Vault can’t lock or delete.',
      confirmText: 'Choose app',
      onConfirm: () =>
        void run(file.id, async () => {
          try {
            if (!(await Sharing.isAvailableAsync())) {
              showStatusMessage({ tone: 'info', text: 'Sharing isn’t available on this device.' });
              return;
            }
            const uri = openedUri ?? (await decrypt(file));
            if (!uri) return;
            const fromViewer = Platform.OS === 'ios' && !!openedUri;
            if (fromViewer) {
              const version = latest.current.lockVersion;
              setViewer(null);
              await new Promise((resolve) => setTimeout(resolve, IOS_VIEWER_DISMISS_MS));
              const { lockVersion: now, focused: inFront, mounted } = latest.current;
              if (now !== version || !inFront || !mounted) {
                await discardOpenedAttachment(uri);
                return;
              }
            }
            noteLeavingApp();
            try {
              await Sharing.shareAsync(uri, { mimeType: file.mime, dialogTitle: 'Open with' });
            } finally {
              // The viewer would have deleted its copy when it closed.
              if (fromViewer) await discardOpenedAttachment(uri);
            }
          } catch {
            showStatusMessage({ tone: 'error', text: 'Couldn’t open that file in another app.' });
          }
        }),
    });

  const open = (file: AttachmentMeta) => {
    if (!isImage(file)) {
      openWith(file);
      return;
    }
    void run(file.id, async () => {
      const uri = await decrypt(file);
      if (uri) setViewer({ uri, file });
    });
  };

  const confirmRemove = (file: AttachmentMeta) =>
    confirm({
      title: 'Remove this file?',
      // Generic on purpose: a native dialog can outlive a lock.
      message: 'It is deleted from this entry for good.',
      confirmText: 'Remove',
      destructive: true,
      onConfirm: () =>
        void run(file.id, async () => {
          if (await removeAttachment(entryId, file.id)) haptics.warning();
        }),
    });

  return (
    <>
      <Section
        title="Files"
        footer={`Encrypted, and included in your backups. Up to ${formatFileSize(MAX_ATTACHMENT_BYTES)} each and ${formatFileSize(MAX_VAULT_ATTACHMENT_BYTES)} in total.`}
      >
        {(files ?? []).map((file) => (
          <View key={file.id} style={styles.fileRow}>
            <ListRow
              icon={iconFor(file)}
              title={file.name}
              subtitle={formatFileSize(file.size)}
              onPress={() => open(file)}
              chevron={false}
              loading={busy === file.id}
              accessibilityLabel={`Open ${file.name}, ${formatFileSize(file.size)}`}
              style={styles.fileBody}
            />
            <IconButton
              name="trash-outline"
              label={`Remove ${file.name}`}
              color={colors.textMuted}
              onPress={() => confirmRemove(file)}
              disabled={busy !== null}
            />
          </View>
        ))}
        {HAS_PHOTO_PICKER ? (
          <ListRow
            key="add-photo"
            icon="image-outline"
            title="Add photo"
            subtitle="From your photo library"
            onPress={() => void addPhoto()}
            chevron={false}
            loading={busy === ADDING_PHOTO}
            disabled={busy !== null && busy !== ADDING_PHOTO}
          />
        ) : null}
        <ListRow
          key="add"
          icon="attach-outline"
          title="Add file"
          subtitle={HAS_PHOTO_PICKER ? 'PDF, scan or anything else in Files' : 'Photo, scan, PDF or any other file'}
          onPress={() => void add()}
          chevron={false}
          loading={busy === ADDING}
          disabled={busy !== null && busy !== ADDING}
        />
      </Section>

      {/* Its own window, above the lock overlay: never shown while locked. Android copies the
          screenshot block onto it. */}
      <Modal
        visible={!!viewer && focused && !sessionLocked}
        onRequestClose={closeViewer}
        animationType="fade"
      >
        {viewer ? (
          <View
            style={[styles.viewer, { paddingTop: insets.top, paddingBottom: insets.bottom + 8 }]}
          >
            <View style={styles.viewerBar}>
              <IconButton name="close" label="Close file" onPress={closeViewer} />
              <Text style={[textStyles.headline, styles.viewerTitle]} numberOfLines={1}>
                {viewer.file.name}
              </Text>
            </View>
            <Image
              source={{ uri: viewer.uri }}
              style={styles.image}
              resizeMode="contain"
              accessibilityLabel={viewer.file.name}
            />
            <Button
              title="Open with…"
              icon="open-outline"
              variant="secondary"
              onPress={() => openWith(viewer.file, viewer.uri)}
              style={styles.viewerButton}
            />
          </View>
        ) : null}
      </Modal>
    </>
  );
};

export default AttachmentsSection;

const useStyles = makeStyles(({ colors }) => ({
  fileRow: { flexDirection: 'row', alignItems: 'center', paddingRight: 4 },
  fileBody: { flex: 1, minWidth: 0 },
  viewer: { flex: 1, backgroundColor: colors.background, gap: 8 },
  viewerBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, gap: 4 },
  viewerTitle: { flex: 1, minWidth: 0 },
  image: { flex: 1, width: '100%' },
  viewerButton: { marginHorizontal: layout.gutter },
}));
