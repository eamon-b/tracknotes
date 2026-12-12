/**
 * The map's "Centre on my location" button: one tap centres the map on the
 * location arrow, zoomed in to at least `CENTER_ON_ME_ZOOM` (16), and nothing
 * more — the ⦿ button's follow mode is left as it is.
 *
 * It keeps its slot in the FAB stack whether or not there is a fix, so the
 * stack never jumps as GPS comes and goes; without a fix it is greyed and
 * inert, as the ⦿ button is grey until there is one.
 */

import React from 'react';
import { Pressable, StyleSheet } from 'react-native';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useTheme } from '../../theme';
import { glyphSizes, radii, spacing, touchTarget } from '../../tokens';

export function CentreOnMeButton({
  hasFix,
  onPress,
  bottom,
}: {
  hasFix: boolean;
  onPress: () => void;
  /** Its place in the FAB stack. */
  bottom: number;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={!hasFix}
      accessibilityRole="button"
      accessibilityLabel="Centre on my location"
      accessibilityHint={hasFix ? undefined : 'Turn on your location first'}
      accessibilityState={{ disabled: !hasFix }}
      style={({ pressed }) => [
        styles.fab,
        { bottom, backgroundColor: colors.surfaceElevated, borderColor: colors.border },
        pressed && styles.pressed,
      ]}
    >
      <MaterialCommunityIcons
        name="navigation"
        size={glyphSizes.lg}
        color={hasFix ? colors.gps : colors.textSecondary}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // The map's FAB, as MapPane draws it.
  fab: {
    position: 'absolute',
    right: spacing.lg,
    width: touchTarget.min,
    height: touchTarget.min,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.6,
  },
});
