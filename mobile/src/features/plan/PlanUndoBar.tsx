/**
 * The bar under the Plan screen after an edit took stops out (`plan-undo.ts`):
 * what went, and Undo. It stays until it is used, dismissed, or the stops are
 * edited again — no timer, which would hurry a hiker with cold hands and anyone
 * using a screen reader.
 */

import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme';
import { spacing, touchTarget, typography } from '../../tokens';

export function PlanUndoBar({
  text,
  onUndo,
  onDismiss,
}: {
  text: string;
  onUndo: () => void;
  onDismiss: () => void;
}) {
  const { colors } = useTheme();
  const { bottom } = useSafeAreaInsets();
  const button = (label: string, a11y: string, onPress: () => void, color: string) => (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    >
      <Text style={[styles.buttonText, { color }]}>{label}</Text>
    </Pressable>
  );
  return (
    <View
      style={[
        styles.bar,
        {
          backgroundColor: colors.surfaceElevated,
          borderTopColor: colors.border,
          paddingBottom: bottom,
        },
      ]}
    >
      <Text
        style={[styles.text, { color: colors.textPrimary }]}
        numberOfLines={3}
        accessibilityLiveRegion="polite"
      >
        {text}
      </Text>
      {button('Undo', 'Undo', onUndo, colors.accent)}
      {button('Dismiss', 'Dismiss undo', onDismiss, colors.textSecondary)}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingLeft: spacing.lg,
  },
  text: { ...typography.bodySmall, flex: 1, paddingVertical: spacing.sm },
  button: {
    minHeight: touchTarget.min,
    minWidth: touchTarget.min,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  buttonText: { ...typography.titleSmall },
  pressed: { opacity: 0.6 },
});
