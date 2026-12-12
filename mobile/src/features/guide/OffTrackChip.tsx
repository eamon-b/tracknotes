/**
 * The distance strip's off-track chip: the section the hiker is in, or the
 * next one ahead, by kind and distance (`off-track-chip.ts`). A tap shows the
 * data's note and source. Renders nothing on a trail with no sections ahead.
 *
 * Its own component so the strip gains one line, not the wording.
 */

import React, { useMemo } from 'react';
import { Alert, Pressable, StyleSheet, Text } from 'react-native';
import { formatDistance } from '@lib/format-distance';
import { useTheme } from '../../theme';
import { radii, spacing, typography } from '../../tokens';
import { useSettingsStore } from '../../state/settings-store';
import { offTrackChipText } from './off-track-chip';

export function OffTrackChip({
  sections,
  currentKm,
}: {
  /** The guide trail's `offTrackSections`, in the same km as `currentKm`. */
  sections: unknown;
  currentKm: number | null;
}) {
  const { colors } = useTheme();
  const units = useSettingsStore((s) => s.units);
  const chip = useMemo(
    () =>
      currentKm == null
        ? null
        : offTrackChipText(sections, currentKm, (km) => formatDistance(km, units)),
    [sections, currentKm, units],
  );
  if (!chip) return null;
  return (
    <Pressable
      onPress={() => Alert.alert(chip.detailTitle, chip.detailMessage)}
      accessibilityRole="button"
      accessibilityLabel={`${chip.label}: ${chip.value}`}
      accessibilityHint="Shows what the ground is like"
      style={({ pressed }) => [
        styles.chip,
        { backgroundColor: colors.surfaceElevated, borderColor: colors.warning },
        pressed && styles.pressed,
      ]}
    >
      <Text style={[styles.label, { color: colors.textSecondary }]}>{chip.label}</Text>
      <Text style={[styles.value, { color: colors.textPrimary }]}>{chip.value}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  label: {
    ...typography.caption,
  },
  value: {
    ...typography.dataSmall,
    fontVariant: ['tabular-nums'],
  },
  pressed: {
    opacity: 0.6,
  },
});
