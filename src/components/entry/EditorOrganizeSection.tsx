import React from 'react';
import { View } from 'react-native';
import { makeStyles, useTheme } from '../../theming';
import IconButton from '../IconButton';
import { haptics, Section, TextField } from '../ui';
import { noAutofill } from './editorHelpers';
import TokenChip from './TokenChip';

type Props = {
  collection: string;
  onChangeCollection: (value: string) => void;
  folderSuggestions: string[];
  tagInput: string;
  tagList: string[];
  tagSuggestions: string[];
  onChangeTagInput: (value: string) => void;
  onAddTags: (raw: string) => void;
  onRemoveTag: (tag: string) => void;
};

/** Organize section (folder + tags with suggestions) inside `SecretEditorScreen`. */
const EditorOrganizeSection: React.FC<Props> = ({
  collection,
  onChangeCollection,
  folderSuggestions,
  tagInput,
  tagList,
  tagSuggestions,
  onChangeTagInput,
  onAddTags,
  onRemoveTag,
}) => {
  const { colors } = useTheme();
  const styles = useStyles();

  return (
    <Section title="Organize" plain>
      <View style={styles.fields}>
        <View style={styles.tokenField}>
          <TextField
            label="Folder"
            placeholder="None"
            value={collection}
            onChangeText={onChangeCollection}
            accessibilityLabel="Folder"
            {...noAutofill}
          />
          {folderSuggestions.length > 0 ? (
            <View style={styles.chipRow}>
              {folderSuggestions.map((folder) => (
                <TokenChip
                  key={folder}
                  variant="suggestion"
                  label={folder}
                  accessibilityLabel={`Use folder ${folder}`}
                  onPress={() => {
                    haptics.selection();
                    onChangeCollection(folder);
                  }}
                />
              ))}
            </View>
          ) : null}
        </View>

        <View style={styles.tokenField}>
          <TextField
            label="Tags"
            placeholder={tagList.length ? 'Add another tag' : 'Add a tag, e.g. work'}
            helper="Press Enter or type a comma to add a tag."
            value={tagInput}
            onChangeText={onChangeTagInput}
            onSubmitEditing={() => onAddTags(tagInput)}
            submitBehavior="submit"
            returnKeyType="done"
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Tags"
            trailing={
              <IconButton
                name="add-circle"
                label="Add tag"
                color={tagInput.trim() ? colors.accent : colors.textFaint}
                onPress={() => onAddTags(tagInput)}
                disabled={!tagInput.trim()}
              />
            }
            {...noAutofill}
          />
          {tagList.length > 0 ? (
            <View style={styles.chipRow}>
              {tagList.map((tag) => (
                <TokenChip
                  key={tag}
                  variant="token"
                  label={`#${tag}`}
                  accessibilityLabel={`Remove tag ${tag}`}
                  onPress={() => onRemoveTag(tag)}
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
                  onPress={() => onAddTags(tag)}
                />
              ))}
            </View>
          ) : null}
        </View>
      </View>
    </Section>
  );
};

export default EditorOrganizeSection;

const useStyles = makeStyles(() => ({
  fields: { gap: 16 },
  tokenField: { gap: 10 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
}));
