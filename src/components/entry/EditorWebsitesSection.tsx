import React from 'react';
import { Keyboard, Platform, TextInput, View } from 'react-native';
import { makeStyles, useTheme } from '../../theming';
import IconButton from '../IconButton';
import { Button, ListRow, Section, TextField } from '../ui';
import { noAutofill } from './editorHelpers';
import { isAppPackage } from './sites';
import VerifiedBadge from './VerifiedBadge';

type InputRef = React.ComponentRef<typeof TextInput>;

type Props = {
  websiteRef: React.Ref<InputRef>;
  websiteList: string[];
  appCerts?: Record<string, string[]>;
  websiteInput: string;
  websiteError: string | null;
  onChangeWebsiteInput: (value: string) => void;
  onAddWebsite: () => void;
  onRemoveWebsite: (site: string) => void;
  onOpenAppPicker: () => void;
};

/** Websites & Android apps section inside `SecretEditorScreen`. */
const EditorWebsitesSection: React.FC<Props> = ({
  websiteRef,
  websiteList,
  appCerts,
  websiteInput,
  websiteError,
  onChangeWebsiteInput,
  onAddWebsite,
  onRemoveWebsite,
  onOpenAppPicker,
}) => {
  const { colors } = useTheme();
  const styles = useStyles();

  return (
    <Section title="Websites & apps">
      {websiteList.map((site) => {
        const app = isAppPackage(site);
        return (
          <ListRow
            key={site}
            icon={app ? 'phone-portrait-outline' : 'globe-outline'}
            iconColor={colors.info}
            title={site}
            subtitle={app ? 'Android app' : undefined}
            trailing={
              <View style={styles.siteTrailing}>
                {app && appCerts?.[site] ? <VerifiedBadge /> : null}
                <IconButton
                  name="close-circle-outline"
                  label={`Remove ${site}`}
                  color={colors.textMuted}
                  onPress={() => onRemoveWebsite(site)}
                />
              </View>
            }
          />
        );
      })}
      <View key="add-website" style={styles.inlineField}>
        <TextField
          ref={websiteRef}
          placeholder="Add website or app"
          error={websiteError}
          helper={
            Platform.OS === 'ios'
              ? 'The site you sign in to, e.g. github.com'
              : 'Used for autofill, e.g. github.com or com.instagram.android'
          }
          value={websiteInput}
          onChangeText={onChangeWebsiteInput}
          onSubmitEditing={onAddWebsite}
          submitBehavior="submit"
          returnKeyType="done"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          accessibilityLabel="Add website or app"
          trailing={
            <IconButton
              name="add-circle"
              label="Add website"
              color={websiteInput.trim() ? colors.accent : colors.textFaint}
              onPress={onAddWebsite}
              disabled={!websiteInput.trim()}
            />
          }
          {...noAutofill}
        />
        {Platform.OS === 'android' ? (
          <View style={styles.chooseApp}>
            <Button
              title="Choose an app"
              icon="apps-outline"
              variant="secondary"
              onPress={() => {
                Keyboard.dismiss();
                onOpenAppPicker();
              }}
              fullWidth
              accessibilityLabel="Choose an app"
            />
          </View>
        ) : null}
      </View>
    </Section>
  );
};

export default EditorWebsitesSection;

const useStyles = makeStyles(() => ({
  inlineField: { padding: 12 },
  chooseApp: { marginTop: 8 },
  siteTrailing: { flexDirection: 'row', alignItems: 'center', gap: 4 },
}));
