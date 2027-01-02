/**
 * What a list row opens to: the water recorded at the place, the next water, food and bed after the place (each
 * a tap away in the list), and the ways to look at it — on the map, on the
 * elevation profile, or as the place every other row is measured from.
 */

import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useTheme } from '../../theme';
import { glyphSizes, radii, spacing, touchTarget, typography } from '../../tokens';
import { ROW_ICON_SIZE } from './RowIcon';

/** One "Next water" line; `key` is the row to go to, null when there is none. */
export interface NextPlaceLine {
  need: string;
  label: string;
  /** "Tank Hill, 8.2 km", or "no trail waypoint further on". */
  text: string;
  key: string | null;
}

type IconName = React.ComponentProps<typeof MaterialCommunityIcons>['name'];

export function WaypointRowDetails({
  name,
  ownWater,
  next,
  measuring,
  onGoTo,
  onMap,
  onElevation,
  onMeasure,
}: {
  name: string;
  /** What is recorded of the place's own water (`ownWaterText`), or null. */
  ownWater: string | null;
  next: readonly NextPlaceLine[];
  /** Already the place being measured from: the button stops it. */
  measuring: boolean;
  onGoTo: (key: string) => void;
  /** Absent when there is no map or profile to go to. */
  onMap?: () => void;
  onElevation?: () => void;
  /** Absent for a place with no km to measure from. */
  onMeasure?: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.root}>
      {/* First: the next water alone would read as none at the place itself. */}
      {ownWater && <Text style={[styles.nextText, { color: colors.textPrimary }]}>{ownWater}</Text>}
      {next.map((place) => {
        const line = (
          <Text style={[styles.nextText, { color: colors.textSecondary }]}>
            {`${place.label}: `}
            <Text style={place.key != null && { color: colors.accent }}>{place.text}</Text>
          </Text>
        );
        const key = place.key;
        return key == null ? (
          <View key={place.need} style={styles.next}>
            {line}
          </View>
        ) : (
          <Pressable
            key={place.need}
            onPress={() => onGoTo(key)}
            accessibilityRole="button"
            accessibilityLabel={`${place.label}: ${place.text}`}
            accessibilityHint="Goes to it in the list"
            style={({ pressed }) => [styles.next, pressed && styles.pressed]}
          >
            {line}
          </Pressable>
        );
      })}
      <View style={styles.actions}>
        {onMap && (
          <Action icon="map-outline" label="Map" spoken={`Show ${name} on map`} onPress={onMap} />
        )}
        {onElevation && (
          <Action
            icon="chart-areaspline"
            label="Elevation"
            spoken={`Show ${name} on elevation profile`}
            onPress={onElevation}
          />
        )}
        {onMeasure && (
          <Action
            icon="map-marker-distance"
            label={measuring ? 'Stop measuring' : 'Measure from here'}
            spoken={measuring ? `Stop measuring from ${name}` : `Measure from ${name}`}
            onPress={onMeasure}
          />
        )}
      </View>
    </View>
  );
}

function Action({
  icon,
  label,
  spoken,
  onPress,
}: {
  icon: IconName;
  label: string;
  spoken: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      style={({ pressed }) => [
        styles.action,
        { borderColor: colors.border, backgroundColor: colors.surfaceElevated },
        pressed && styles.pressed,
      ]}
    >
      <MaterialCommunityIcons name={icon} size={glyphSizes.sm} color={colors.accent} />
      <Text style={[styles.actionText, { color: colors.accent }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {
    // Under the row's name, clear of its icon.
    paddingLeft: ROW_ICON_SIZE + spacing.md,
    paddingBottom: spacing.md,
  },
  next: {
    minHeight: touchTarget.min,
    justifyContent: 'center',
  },
  nextText: { ...typography.bodySmall },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    paddingTop: spacing.xs,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: touchTarget.min,
    paddingHorizontal: spacing.md,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  actionText: { ...typography.dataSmall },
  pressed: { opacity: 0.6 },
});
