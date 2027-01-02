/**
 * Saving a drawn route: its name, and what it is (a day, an alternate, a side
 * trip, or a type of the hiker's own). The type starts unchosen, since the app
 * cannot know it. Mounted only while open, so each save starts blank.
 */

import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { RouteCategory } from '../../db/routes-repo';
import { Modal } from '../../navigation/Modal';
import { useTheme } from '../../theme';
import { KeyboardAvoidingModalContent } from '../../navigation/KeyboardAwareScrollView';
import { radii, spacing, touchTarget, typography } from '../../tokens';
import { ROUTE_CATEGORIES, type RouteDetails } from './route-category';

export interface SaveRouteSheetProps {
  /** The route's distance, as shown under the title. */
  summary: string;
  /** Custom types already used on this trail, offered under the text box. */
  customCategories: readonly string[];
  onClose: () => void;
  /** Resolves once saved or refused; the sheet closes either way. */
  onSave: (details: RouteDetails) => Promise<void>;
}

const MAX_NAME = 60;
const MAX_CUSTOM = 30;

export function SaveRouteSheet({
  summary,
  customCategories,
  onClose,
  onSave,
}: SaveRouteSheetProps) {
  const { colors } = useTheme();
  const [name, setName] = useState('');
  const [category, setCategory] = useState<RouteCategory | null>(null);
  const [custom, setCustom] = useState('');
  const [saving, setSaving] = useState(false);

  const customName = custom.trim();
  const ready =
    name.trim().length > 0 && category !== null && (category !== 'custom' || customName.length > 0);

  const save = () => {
    if (!ready || saving) return;
    setSaving(true);
    void onSave({
      name: name.trim(),
      category,
      customCategory: category === 'custom' ? customName : null,
    }).finally(onClose);
  };

  const input = [styles.input, { color: colors.textPrimary, borderColor: colors.border }];
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingModalContent>
        <View style={[styles.backdrop, { backgroundColor: colors.scrim }]}>
          <View style={[styles.card, { backgroundColor: colors.surfaceElevated }]}>
            <Text style={[styles.title, { color: colors.textPrimary }]}>Save route</Text>
            <Text style={[styles.hint, { color: colors.textSecondary }]}>{summary}</Text>
            <TextInput
              style={input}
              placeholder="Name, e.g. Day 1 – Redbank Gorge"
              placeholderTextColor={colors.textSecondary}
              accessibilityLabel="Route name"
              value={name}
              onChangeText={setName}
              autoFocus
              maxLength={MAX_NAME}
            />
            <View style={styles.chips} accessibilityRole="radiogroup">
              {ROUTE_CATEGORIES.map((c) => (
                <Chip
                  key={c.category}
                  label={c.label}
                  selected={category === c.category}
                  onPress={() => setCategory(c.category)}
                />
              ))}
            </View>
            {category === 'custom' && (
              <>
                <TextInput
                  style={input}
                  placeholder="Your own type, e.g. Bail-out"
                  placeholderTextColor={colors.textSecondary}
                  accessibilityLabel="Custom type"
                  value={custom}
                  onChangeText={setCustom}
                  maxLength={MAX_CUSTOM}
                />
                {customCategories.length > 0 && (
                  <View style={styles.chips}>
                    {customCategories.map((used) => (
                      <Chip
                        key={used}
                        label={used}
                        selected={customName === used}
                        onPress={() => setCustom(used)}
                      />
                    ))}
                  </View>
                )}
              </>
            )}
            <View style={styles.actions}>
              <Pressable onPress={onClose} accessibilityRole="button" style={styles.button}>
                <Text style={[styles.buttonText, { color: colors.textSecondary }]}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={save}
                disabled={!ready || saving}
                accessibilityRole="button"
                accessibilityLabel="Save route"
                accessibilityState={{ disabled: !ready || saving }}
                style={[
                  styles.button,
                  { backgroundColor: colors.accent },
                  (!ready || saving) && styles.disabled,
                ]}
              >
                <Text style={[styles.buttonText, { color: colors.accentText }]}>Save</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </KeyboardAvoidingModalContent>
    </Modal>
  );
}

function Chip({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected }}
      style={[
        styles.chip,
        { borderColor: selected ? colors.accent : colors.border },
        selected && { backgroundColor: colors.accent },
      ]}
    >
      <Text
        style={[styles.buttonText, { color: selected ? colors.accentText : colors.textPrimary }]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  card: {
    width: '100%',
    borderRadius: radii.lg,
    padding: spacing.lg,
    gap: spacing.md,
  },
  title: {
    ...typography.titleLarge,
  },
  hint: {
    ...typography.bodySmall,
    fontVariant: ['tabular-nums'],
  },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.sm,
    padding: spacing.md,
    minHeight: touchTarget.min,
    ...typography.body,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  chip: {
    minHeight: touchTarget.min,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
  },
  button: {
    minHeight: touchTarget.min,
    minWidth: touchTarget.min,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radii.sm,
  },
  buttonText: {
    ...typography.dataSmall,
  },
  disabled: {
    opacity: 0.4,
  },
});
