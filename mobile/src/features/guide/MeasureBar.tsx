/**
 * "From Tank Hill" and its ✕, pinned over the list while every row is measured
 * from one place, so the figures never read as distances from the hiker.
 */

import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useTheme } from '../../theme';
import { glyphSizes, spacing, touchTarget, typography } from '../../tokens';

export function MeasureBar({ name, onClear }: { name: string; onClear: () => void }) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.bar,
        { backgroundColor: colors.accentSubtle, borderBottomColor: colors.border },
      ]}
    >
      <Text style={[styles.text, { color: colors.textPrimary }]} numberOfLines={1}>
        {`From ${name}`}
      </Text>
      <Pressable
        onPress={onClear}
        accessibilityRole="button"
        accessibilityLabel={`Stop measuring from ${name}`}
        style={({ pressed }) => [styles.clear, pressed && styles.pressed]}
      >
        <MaterialCommunityIcons name="close" size={glyphSizes.md} color={colors.textPrimary} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  text: { ...typography.dataSmall, flex: 1 },
  clear: {
    minWidth: touchTarget.min,
    minHeight: touchTarget.min,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.6 },
});
