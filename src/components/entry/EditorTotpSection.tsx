import React from 'react';
import { Text, TextInput, View } from 'react-native';
import { layout } from '../../theme';
import { makeStyles } from '../../theming';
import { TotpParams } from '../../types';
import { Button, ListRow, Section, TextField } from '../ui';
import { animateNextLayout } from '../ui/motion';
import { noAutofill } from './editorHelpers';
import TotpCodeView from './TotpCodeView';

type InputRef = React.ComponentRef<typeof TextInput>;

type Props = {
  totpRef: React.Ref<InputRef>;
  totpValue: string;
  totpParams: TotpParams | null;
  totpError: string | null;
  totpManual: boolean;
  totpEditing: boolean;
  onChangeTotp: (value: string) => void;
  onSetTotpEditing: (editing: boolean) => void;
  onRemoveTotp: () => void;
  onScanQr: () => void;
  onStartManual: () => void;
};

/** Two-factor authentication setup / preview section inside `SecretEditorScreen`. */
const EditorTotpSection: React.FC<Props> = ({
  totpRef,
  totpValue,
  totpParams,
  totpError,
  totpManual,
  totpEditing,
  onChangeTotp,
  onSetTotpEditing,
  onRemoveTotp,
  onScanQr,
  onStartManual,
}) => {
  const styles = useStyles();

  if (totpParams && !totpEditing) {
    return (
      <Section
        title="Two-factor authentication"
        footer="Codes are generated on this device, even offline."
      >
        <View style={styles.totpPreview}>
          <Text style={styles.totpIssuer} numberOfLines={1}>
            {totpParams.issuer || 'Authenticator code'}
            {totpParams.account ? (
              <Text style={styles.totpAccount}> · {totpParams.account}</Text>
            ) : null}
          </Text>
          <TotpCodeView params={totpParams} compact />
        </View>
        <ListRow
          icon="trash-outline"
          title="Remove 2FA"
          destructive
          chevron={false}
          onPress={onRemoveTotp}
          accessibilityLabel="Remove 2FA"
        />
      </Section>
    );
  }

  if (totpManual || totpValue) {
    return (
      <Section title="Two-factor authentication" plain>
        <TextField
          ref={totpRef}
          label="Setup key"
          error={totpError}
          helper="Paste the key or otpauth:// link from the site’s 2FA setup page (often under “Can’t scan?”)."
          placeholder="e.g. JBSW Y3DP EHPK 3PXP"
          value={totpValue}
          onChangeText={onChangeTotp}
          onFocus={() => onSetTotpEditing(true)}
          onBlur={() => onSetTotpEditing(false)}
          onSubmitEditing={() => onSetTotpEditing(false)}
          autoFocus={totpManual && !totpValue}
          mono
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          returnKeyType="done"
          accessibilityLabel="2FA setup key"
          {...noAutofill}
        />
        <Button
          title="Cancel"
          variant="tertiary"
          onPress={onRemoveTotp}
          accessibilityLabel="Cancel adding 2FA"
          style={styles.cancelTotp}
        />
      </Section>
    );
  }

  return (
    <Section
      title="Two-factor authentication"
      footer="Keep the 2FA code next to the password so signing in is one step."
    >
      <ListRow
        icon="qr-code-outline"
        title="Scan QR code"
        onPress={onScanQr}
        accessibilityLabel="Scan QR code"
      />
      <ListRow
        icon="keypad-outline"
        title="Enter setup key"
        onPress={() => {
          animateNextLayout('expand');
          onStartManual();
        }}
        accessibilityLabel="Enter setup key"
      />
    </Section>
  );
};

export default EditorTotpSection;

const useStyles = makeStyles(({ textStyles }) => ({
  totpPreview: { paddingHorizontal: layout.gutter, paddingVertical: 14, gap: 6 },
  totpIssuer: { ...textStyles.body, fontWeight: '600' },
  totpAccount: { ...textStyles.subhead },
  cancelTotp: { alignSelf: 'flex-start', marginTop: 8, paddingHorizontal: 4 },
}));
