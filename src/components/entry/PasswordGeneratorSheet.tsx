import React from 'react';
import { Text, View } from 'react-native';
import { GeneratorMode } from '../../storage/generatorPrefs';
import { radii } from '../../theme';
import { makeStyles } from '../../theming';
import { PasswordOptions } from '../../types';
import { PassphraseOptions } from '../../vault/passphrase';
import FadeIn from '../app/FadeIn';
import GeneratorPanel, { GENERATOR_MODE_OPTIONS, PassphrasePanel } from '../app/GeneratorPanel';
import StrengthMeter from '../app/StrengthMeter';
import IconButton from '../IconButton';
import { Button, haptics, SegmentedControl, Sheet } from '../ui';
import { motion } from '../ui/motion';

type Props = {
  visible: boolean;
  onClose: () => void;
  genMode: GeneratorMode;
  onChangeGenMode: (mode: GeneratorMode) => void;
  candidate: string;
  onRegenerate: () => void;
  options: PasswordOptions;
  onChangeOptions: (next: PasswordOptions) => void;
  phraseOptions: PassphraseOptions;
  onChangePhraseOptions: (next: PassphraseOptions) => void;
  onApply: () => void;
};

/** Modal sheet for generating a password or passphrase directly inside `SecretEditorScreen`. */
const PasswordGeneratorSheet: React.FC<Props> = ({
  visible,
  onClose,
  genMode,
  onChangeGenMode,
  candidate,
  onRegenerate,
  options,
  onChangeOptions,
  phraseOptions,
  onChangePhraseOptions,
  onApply,
}) => {
  const styles = useStyles();

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={genMode === 'passphrase' ? 'Generate passphrase' : 'Generate password'}
      footer={
        <Button
          title={genMode === 'passphrase' ? 'Use passphrase' : 'Use password'}
          icon="checkmark"
          onPress={onApply}
          fullWidth
          size="lg"
        />
      }
    >
      <View style={styles.sheetStrength}>
        <SegmentedControl
          accessibilityLabel="Generator type"
          options={GENERATOR_MODE_OPTIONS}
          value={genMode}
          onChange={onChangeGenMode}
        />
      </View>
      <View style={styles.candidateBox}>
        <FadeIn key={candidate} style={styles.candidateFade} duration={motion.duration.short}>
          <Text style={styles.candidate} selectable accessibilityLabel={`Generated password ${candidate}`}>
            {candidate}
          </Text>
        </FadeIn>
        <IconButton
          name="refresh"
          label="Generate another"
          onPress={() => {
            haptics.light();
            onRegenerate();
          }}
        />
      </View>
      {genMode === 'passphrase' ? null : (
        <View style={styles.sheetStrength}>
          <StrengthMeter password={candidate} />
        </View>
      )}
      {genMode === 'passphrase' ? (
        <PassphrasePanel options={phraseOptions} onChange={onChangePhraseOptions} />
      ) : (
        <GeneratorPanel options={options} onChange={onChangeOptions} />
      )}
    </Sheet>
  );
};

export default PasswordGeneratorSheet;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  candidateBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 64,
    paddingLeft: 16,
    paddingRight: 4,
    borderRadius: radii.md,
    backgroundColor: colors.codeBg,
    borderWidth: 1,
    borderColor: colors.codeBorder,
  },
  candidateFade: { flex: 1 },
  candidate: { ...textStyles.mono, flex: 1, paddingVertical: 12 },
  sheetStrength: { marginTop: 12, marginBottom: 16 },
}));
