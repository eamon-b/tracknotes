/**
 * The navigation tools' readouts over the map, under the scale bar: the fix
 * warning, the compass calibration hint, and one card of straight-line
 * readouts (back to the trail, to a chosen place, a measurement, a bearing).
 *
 * Each readout says how far, which way (true bearing and compass point) and,
 * while the compass has a heading, an arrow turned to point that way from
 * where the phone faces. Every one of them is a straight line, and the card
 * says so: it knows nothing of the ground between. The hiker decides.
 */

import React from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { formatDistance, type DistanceUnit } from '@lib/format-distance';
import { formatBearing, relativeBearing } from '@lib/nav-geometry';
import { useTheme } from '../../theme';
import { glyphSizes, radii, spacing, touchTarget, typography } from '../../tokens';
import { formatShortDistance } from '../guide/waypoint-filters';
import type { MapNavigation, NavLeg } from './use-map-navigation';

/** "230 m" under a kilometre, else "2.3 km" (or the hiker's miles/feet). */
export function legDistance(metres: number, units: DistanceUnit): string {
  return metres < 1000 ? formatShortDistance(metres, units) : formatDistance(metres / 1000, units);
}

/** "+240 m" / "−80 m" / "level". */
export function climbText(climbM: number, units: DistanceUnit): string {
  const rounded = Math.round(climbM);
  if (Math.abs(rounded) < 5) return 'about level';
  return `${rounded > 0 ? '+' : '−'}${formatShortDistance(Math.abs(rounded), units)}`;
}

/** The readout line for a leg: "230 m · 045° NE", plus the climb when known. */
export function legText(leg: NavLeg, units: DistanceUnit): string {
  const parts = [legDistance(leg.distanceM, units), formatBearing(leg.bearingDeg)];
  if (leg.climbM != null) parts.push(climbText(leg.climbM, units));
  return parts.join(' · ');
}

/** Which way to turn, in words, for screen readers: "ahead", "40° right", "behind". */
export function turnWords(rel: number): string {
  const a = Math.round(Math.abs(rel));
  if (a <= 10) return 'ahead';
  if (a >= 170) return 'behind you';
  return `${a}° ${rel > 0 ? 'right' : 'left'}`;
}

function RelativeArrow({ bearingDeg, heading }: { bearingDeg: number; heading: number | null }) {
  const { colors } = useTheme();
  if (heading == null) return null;
  const rel = relativeBearing(bearingDeg, heading);
  return (
    <View
      accessible
      accessibilityLabel={turnWords(rel)}
      style={[styles.arrow, { transform: [{ rotate: `${rel}deg` }] }]}
    >
      <MaterialCommunityIcons name="navigation" size={glyphSizes.md} color={colors.gps} />
    </View>
  );
}

function ReadoutRow({
  title,
  leg,
  heading,
  units,
  action,
}: {
  title: string;
  leg: NavLeg;
  heading: number | null;
  units: DistanceUnit;
  action?: { label: string; a11y: string; onPress: () => void };
}) {
  const { colors } = useTheme();
  const text = legText(leg, units);
  return (
    <View style={styles.row}>
      <RelativeArrow bearingDeg={leg.bearingDeg} heading={heading} />
      <View
        style={styles.rowText}
        accessible
        accessibilityLabel={`${title}: ${text}, straight line`}
      >
        <Text style={[styles.rowTitle, { color: colors.textSecondary }]} numberOfLines={1}>
          {title}
        </Text>
        <Text style={[styles.rowValue, { color: colors.textPrimary }]}>{text}</Text>
      </View>
      {action ? <SmallButton {...action} /> : null}
    </View>
  );
}

function SmallButton({
  label,
  a11y,
  onPress,
}: {
  label: string;
  a11y: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      hitSlop={spacing.sm}
      style={({ pressed }) => [styles.smallButton, pressed && styles.pressed]}
    >
      <Text style={[styles.smallButtonText, { color: colors.accent }]}>{label}</Text>
    </Pressable>
  );
}

export function NavigationChrome({ nav }: { nav: MapNavigation }) {
  const { colors } = useTheme();
  const { readouts, units, heading, fixQuality, landmark } = nav;
  const anyReadout =
    readouts.toTrail || readouts.toLeft || readouts.goto || nav.measuring || landmark.open;

  return (
    <>
      {fixQuality.text ? (
        <View
          accessibilityRole="alert"
          style={[
            styles.pill,
            { backgroundColor: colors.surfaceElevated, borderColor: colors.warning },
          ]}
        >
          <MaterialCommunityIcons
            name="crosshairs-question"
            size={typography.caption.fontSize}
            color={colors.warning}
          />
          <Text style={[styles.pillText, { color: colors.textPrimary }]}>{fixQuality.text}</Text>
        </View>
      ) : null}

      {nav.showCalibrationHint ? (
        <View
          style={[
            styles.card,
            { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
          ]}
        >
          <View style={styles.row}>
            <MaterialCommunityIcons
              name="compass-off-outline"
              size={glyphSizes.md}
              color={colors.textSecondary}
            />
            <Text style={[styles.hint, { color: colors.textPrimary }]}>
              The compass needs calibrating: move your phone in a figure-8 a few times.
            </Text>
            <SmallButton
              label="Dismiss"
              a11y="Dismiss the compass calibration hint"
              onPress={nav.dismissCalibrationHint}
            />
          </View>
        </View>
      ) : null}

      {anyReadout ? (
        <View
          style={[
            styles.card,
            { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
          ]}
        >
          {readouts.toTrail ? (
            <ReadoutRow
              title="Nearest point on the trail"
              leg={readouts.toTrail}
              heading={heading}
              units={units}
            />
          ) : null}
          {readouts.toLeft ? (
            <ReadoutRow
              title="Where you left the trail"
              leg={readouts.toLeft}
              heading={heading}
              units={units}
            />
          ) : null}
          {readouts.goto ? (
            <ReadoutRow
              title={readouts.goto.name}
              leg={readouts.goto}
              heading={heading}
              units={units}
              action={{
                label: 'Stop',
                a11y: `Stop going to ${readouts.goto.name}`,
                onPress: () => nav.setTarget(null),
              }}
            />
          ) : nav.target ? (
            <View style={styles.row}>
              <Text style={[styles.hint, { color: colors.textSecondary }]}>
                {`Going to ${nav.target.name}: turn on your location to see how far.`}
              </Text>
              <SmallButton
                label="Stop"
                a11y={`Stop going to ${nav.target.name}`}
                onPress={() => nav.setTarget(null)}
              />
            </View>
          ) : null}
          {nav.measuring ? (
            readouts.measure ? (
              <ReadoutRow
                title="Measured (tap again to start over)"
                leg={readouts.measure}
                heading={null}
                units={units}
                action={{ label: 'Done', a11y: 'Stop measuring', onPress: nav.stopMeasuring }}
              />
            ) : (
              <View style={styles.row}>
                <Text style={[styles.hint, { color: colors.textPrimary }]}>
                  {nav.measurePointCount === 0
                    ? 'Tap two points on the map to measure between them.'
                    : 'Now tap the second point.'}
                </Text>
                <SmallButton label="Cancel" a11y="Stop measuring" onPress={nav.stopMeasuring} />
              </View>
            )
          ) : null}
          {landmark.open ? <LandmarkRows nav={nav} /> : null}
          <Text style={[styles.footnote, { color: colors.textSecondary }]}>
            Straight lines, not routes: check the ground between.
          </Text>
        </View>
      ) : null}
    </>
  );
}

/** Take a bearing: point the phone, read it, lock it, optionally draw it. */
function LandmarkRows({ nav }: { nav: MapNavigation }) {
  const { colors } = useTheme();
  const { landmark, heading } = nav;
  const shown = landmark.lockedBearing ?? heading;
  // The OS had no true heading (no fix yet, on Android): say so, as every
  // other bearing on screen is from true north.
  const magnetic = landmark.lockedBearing != null ? landmark.lockedMagnetic : nav.headingMagnetic;
  return (
    <View style={styles.landmark}>
      <View style={styles.row}>
        <View style={styles.rowText}>
          <Text style={[styles.rowTitle, { color: colors.textSecondary }]}>
            {landmark.lockedBearing != null
              ? 'Bearing (locked)'
              : 'Point the top of the phone at it'}
          </Text>
          <Text
            accessibilityLiveRegion={landmark.lockedBearing != null ? 'polite' : 'none'}
            style={[styles.bearing, { color: colors.textPrimary }]}
          >
            {shown != null
              ? `${formatBearing(shown)}${magnetic ? ' magnetic' : ''}`
              : 'No compass reading'}
          </Text>
        </View>
        {landmark.lockedBearing != null ? (
          <SmallButton label="Unlock" a11y="Unlock the bearing" onPress={landmark.unlock} />
        ) : (
          <SmallButton label="Lock" a11y="Lock this bearing" onPress={landmark.lock} />
        )}
        <SmallButton label="Close" a11y="Close the bearing tool" onPress={landmark.close} />
      </View>
      {landmark.lockedBearing != null && landmark.canDraw ? (
        <View style={styles.row}>
          <Text style={[styles.hint, { color: colors.textPrimary }]}>
            Draw this bearing from you on the map
          </Text>
          <Switch
            value={landmark.drawn}
            onValueChange={landmark.setDrawn}
            accessibilityRole="switch"
            accessibilityLabel="Draw the bearing on the map"
            accessibilityState={{ checked: landmark.drawn }}
            trackColor={{ true: colors.accentMuted, false: colors.border }}
            thumbColor={landmark.drawn ? colors.accent : colors.surface}
          />
        </View>
      ) : null}
      <Text style={[styles.footnote, { color: colors.textSecondary }]}>
        Degrees from true north where the phone knows it, else magnetic.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.full,
    borderWidth: 1,
  },
  pillText: {
    ...typography.caption,
    fontWeight: '600',
  },
  card: {
    alignSelf: 'stretch',
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: spacing.xs,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  rowText: {
    flex: 1,
  },
  rowTitle: {
    ...typography.caption,
  },
  rowValue: {
    ...typography.dataSmall,
    fontVariant: ['tabular-nums'],
  },
  bearing: {
    ...typography.titleLarge,
    fontVariant: ['tabular-nums'],
  },
  hint: {
    ...typography.bodySmall,
    flex: 1,
  },
  footnote: {
    ...typography.caption,
  },
  arrow: {
    width: glyphSizes.lg,
    alignItems: 'center',
  },
  smallButton: {
    minHeight: touchTarget.min,
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
  },
  smallButtonText: {
    ...typography.bodySmall,
    fontWeight: '600',
  },
  landmark: {
    gap: spacing.xs,
  },
  pressed: {
    opacity: 0.6,
  },
});
