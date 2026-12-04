import React, { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { makeStyles, useTheme } from '../../theming';
import { normalizeTags } from '../../vault/vaultHelpers';
import { useVaultActions, useVaultState } from '../../vault/VaultProvider';
import TokenChip from '../entry/TokenChip';
import { noAutofill } from '../entry/editorHelpers';
import IconButton from '../IconButton';
import { Button, haptics, Sheet, TextField } from '../ui';
import { SelectGroup, SelectRow } from './FilterControls';

type Props = {
  visible: boolean;
  selectedIds: readonly string[];
  folders: { name: string; count: number }[];
  allTags: string[];
  onClose: () => void;
  onApplied: () => void;
};

type FolderAction = 'keep' | 'clear' | 'set';

/** Bottom sheet for moving selected entries to a folder and/or adding tags in one batch. */
const BatchOrganizeSheet: React.FC<Props> = ({
  visible,
  selectedIds,
  folders,
  allTags,
  onClose,
  onApplied,
}) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const { batchUpdateEntries } = useVaultActions();
  const lockVersion = useVaultState((s) => s.lockVersion);
  const [folderAction, setFolderAction] = useState<FolderAction>('keep');
  const [folderInput, setFolderInput] = useState('');
  const [tagsToAdd, setTagsToAdd] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!visible) {
      setFolderAction('keep');
      setFolderInput('');
      setTagsToAdd([]);
      setTagInput('');
      setSaving(false);
    }
  }, [visible, lockVersion]);

  const pendingTags = useMemo(
    () => normalizeTags([...tagsToAdd, tagInput].join(',')),
    [tagsToAdd, tagInput],
  );

  const tagSuggestions = useMemo(() => {
    const typed = tagInput.trim().toLowerCase();
    return allTags
      .filter((t) => !tagsToAdd.includes(t) && (!typed || t.includes(typed)))
      .slice(0, 8);
  }, [allTags, tagsToAdd, tagInput]);

  const addTags = (raw: string) => {
    if (!raw.trim()) return;
    haptics.selection();
    setTagsToAdd((prev) => normalizeTags([...prev, raw].join(',')));
    setTagInput('');
  };

  const changeTagInput = (value: string) => {
    if (value.includes(',')) {
      const parts = value.split(',');
      const rest = parts.pop() ?? '';
      addTags(parts.join(','));
      setTagInput(rest.trimStart());
      return;
    }
    setTagInput(value);
  };

  const removeTag = (tag: string) => {
    haptics.selection();
    setTagsToAdd((prev) => prev.filter((t) => t !== tag));
  };

  const hasFolderChange =
    folderAction === 'clear' || (folderAction === 'set' && folderInput.trim().length > 0);
  const hasChanges = hasFolderChange || pendingTags.length > 0;

  const handleApply = async () => {
    if (!hasChanges || saving || selectedIds.length === 0) return;
    const patch: { collection?: string; addTags?: string[] } = {};
    if (folderAction === 'clear') {
      patch.collection = '';
    } else if (folderAction === 'set' && folderInput.trim()) {
      patch.collection = folderInput.trim();
    }
    if (pendingTags.length > 0) {
      patch.addTags = pendingTags;
    }

    setSaving(true);
    try {
      const ok = await batchUpdateEntries(selectedIds, patch);
      if (ok) {
        haptics.success();
        onApplied();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Organize items"
      subtitle={
        selectedIds.length === 1
          ? '1 item selected'
          : `${selectedIds.length} items selected`
      }
      footer={
        <>
          <Button
            title={saving ? 'Applying…' : 'Apply'}
            icon="checkmark"
            onPress={() => void handleApply()}
            loading={saving}
            disabled={!hasChanges || saving}
            size="lg"
            fullWidth
          />
          <Button
            title="Cancel"
            variant="secondary"
            onPress={onClose}
            disabled={saving}
            fullWidth
          />
        </>
      }
    >
      <View style={styles.content}>
        <View style={styles.group}>
          <Text style={styles.groupTitle} accessibilityRole="header">
            Folder
          </Text>
          <TextField
            label="Move to folder"
            placeholder="Type a folder name or leave empty"
            value={folderInput}
            onChangeText={(value) => {
              setFolderInput(value);
              setFolderAction(value.trim() ? 'set' : 'keep');
            }}
            accessibilityLabel="Move to folder"
            {...noAutofill}
          />
          <SelectGroup>
            <SelectRow
              label="Keep current folder"
              icon="folder-open-outline"
              selected={folderAction === 'keep'}
              onPress={() => {
                setFolderAction('keep');
                setFolderInput('');
              }}
            />
            <SelectRow
              label="Remove from folder"
              icon="close-circle-outline"
              selected={folderAction === 'clear'}
              onPress={() => {
                setFolderAction('clear');
                setFolderInput('');
              }}
            />
            {folders.map((folder) => (
              <SelectRow
                key={folder.name}
                label={folder.name}
                icon="folder-outline"
                count={folder.count}
                selected={folderAction === 'set' && folderInput.trim() === folder.name}
                onPress={() => {
                  setFolderAction('set');
                  setFolderInput(folder.name);
                }}
              />
            ))}
          </SelectGroup>
        </View>

        <View style={styles.group}>
          <Text style={styles.groupTitle} accessibilityRole="header">
            Add tags
          </Text>
          <TextField
            placeholder={tagsToAdd.length ? 'Add another tag' : 'Add a tag, e.g. work'}
            helper="Adds these tags to each selected item. Existing tags are kept."
            value={tagInput}
            onChangeText={changeTagInput}
            onSubmitEditing={() => addTags(tagInput)}
            submitBehavior="submit"
            returnKeyType="done"
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Tags to add"
            trailing={
              <IconButton
                name="add-circle"
                label="Add tag"
                color={tagInput.trim() ? colors.accent : colors.textFaint}
                onPress={() => addTags(tagInput)}
                disabled={!tagInput.trim()}
              />
            }
            {...noAutofill}
          />
          {tagsToAdd.length > 0 ? (
            <View style={styles.chipRow}>
              {tagsToAdd.map((tag) => (
                <TokenChip
                  key={tag}
                  variant="token"
                  label={`#${tag}`}
                  accessibilityLabel={`Remove tag ${tag}`}
                  onPress={() => removeTag(tag)}
                />
              ))}
            </View>
          ) : null}
          {tagSuggestions.length > 0 ? (
            <View style={styles.chipRow}>
              {tagSuggestions.map((tag) => (
                <TokenChip
                  key={tag}
                  variant="suggestion"
                  label={tag}
                  accessibilityLabel={`Add tag ${tag}`}
                  onPress={() => addTags(tag)}
                />
              ))}
            </View>
          ) : null}
        </View>
      </View>
    </Sheet>
  );
};

export default BatchOrganizeSheet;

const useStyles = makeStyles(({ textStyles }) => ({
  content: { gap: 20, paddingBottom: 8 },
  group: { gap: 10 },
  groupTitle: { ...textStyles.sectionHeader, paddingHorizontal: 4 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
}));
