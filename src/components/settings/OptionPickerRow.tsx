import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useState } from 'react';
import { useTheme } from '../../theming';
import { haptics, ListRow, Section, Sheet } from '../ui';

export type PickerOption<T extends string> = {
  value: T;
  /** Short value shown on the row ("30 seconds"). */
  label: string;
  /** Longer line in the sheet. */
  description?: string;
};

type Props<T extends string> = {
  title: string;
  subtitle?: string;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  options: PickerOption<T>[];
  value: T;
  onChange: (value: T) => void;
  sheetTitle?: string;
  sheetSubtitle?: string;
};

/** A settings row showing the current choice; tapping it opens a sheet of options. */
function OptionPickerRow<T extends string>({
  title,
  subtitle,
  icon,
  options,
  value,
  onChange,
  sheetTitle,
  sheetSubtitle,
}: Props<T>) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);

  return (
    <>
      <ListRow
        title={title}
        subtitle={subtitle}
        icon={icon}
        value={current?.label}
        onPress={() => {
          haptics.light();
          setOpen(true);
        }}
        accessibilityHint="Opens a list of choices"
      />
      <Sheet
        visible={open}
        onClose={() => setOpen(false)}
        title={sheetTitle ?? title}
        subtitle={sheetSubtitle}
      >
        <Section separatorInset={16}>
          {options.map((option) => {
            const selected = option.value === value;
            return (
              <ListRow
                key={option.value}
                title={option.label}
                subtitle={option.description}
                chevron={false}
                trailing={
                  <Ionicons
                    name={selected ? 'radio-button-on' : 'radio-button-off'}
                    size={22}
                    color={selected ? colors.accent : colors.textFaint}
                  />
                }
                accessibilityRole="radio"
                selected={selected}
                accessibilityLabel={`${option.label}${option.description ? `, ${option.description}` : ''}`}
                onPress={() => {
                  if (!selected) haptics.selection();
                  onChange(option.value);
                  setOpen(false);
                }}
              />
            );
          })}
        </Section>
      </Sheet>
    </>
  );
}

export default OptionPickerRow;
