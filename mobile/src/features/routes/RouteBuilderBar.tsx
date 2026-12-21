/**
 * The route builder's toolbar, pinned to the bottom of the map while drawing.
 *
 * Top to bottom: what the next tap follows (the trail, mapped paths, or a
 * straight line); how far the route is and what the last tap added; what the
 * builder has to say (how to start, that it is searching, why a tap added
 * nothing); then Undo, Back to start, Close and Save. Close leaves nothing
 * behind, so measuring a distance needs no save.
 */

import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { formatElevation, type DistanceUnit } from '@lib/format-distance';
import { useTheme } from '../../theme';
import { radii, spacing, touchTarget, typography } from '../../tokens';
import type { Route } from '../../db/routes-repo';
import { SegmentedControl } from '../guide/SegmentedControl';
import { legDistance } from '../navigation/NavigationChrome';
import { BUILDER_MODES } from './route-builder';
import { usedCustomCategories, type RouteDetails } from './route-category';
import { SaveRouteSheet } from './SaveRouteSheet';
import type { RouteBuilder } from './use-route-builder';

const MODE_OPTIONS = BUILDER_MODES.map(({ mode, label }) => ({ value: mode, label }));

export interface RouteBuilderBarProps {
  builder: RouteBuilder;
  unit: DistanceUnit;
  /** What is wrong with the GPS fix a route would start from ("fix 6 min old"), if anything. */
  fixWarning: string | null;
  /** The trail's saved routes, for the custom types already in use. */
  savedRoutes: readonly Route[] | undefined;
  onSave: (details: RouteDetails) => Promise<void>;
}

/** "↑ 320 m ↓ 80 m", saying so when it leaves out the parts off the trail. */
function climbText(builder: RouteBuilder, unit: DistanceUnit): string | null {
  const { ascentM, descentM, climbPartial } = builder;
  if (ascentM === 0 && descentM === 0) return null;
  const climb = `↑ ${formatElevation(ascentM, unit)} ↓ ${formatElevation(descentM, unit)}`;
  return climbPartial ? `${climb} (trail only)` : climb;
}

export function RouteBuilderBar({
  builder,
  unit,
  fixWarning,
  savedRoutes,
  onSave,
}: RouteBuilderBarProps) {
  const { colors } = useTheme();
  const [saveOpen, setSaveOpen] = useState(false);
  const { points, mode, totalKm, lastKm, searching, problem, locating } = builder;
  const started = points.length > 0;
  const total = legDistance(totalKm * 1000, unit);
  const details = [
    lastKm !== null ? `Last +${legDistance(lastKm * 1000, unit)}` : null,
    climbText(builder, unit),
  ].filter(Boolean);
  const hint = BUILDER_MODES.find((m) => m.mode === mode)?.hint;

  return (
    <View
      style={[styles.bar, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}
    >
      <SegmentedControl options={MODE_OPTIONS} value={mode} onChange={builder.setMode} />

      {started ? (
        <View accessibilityLiveRegion="polite" style={styles.readout}>
          <Text style={[styles.km, { color: colors.textPrimary }]}>{total}</Text>
          <Text style={[styles.details, { color: colors.textSecondary }]}>
            {details.length > 0 ? details.join(' · ') : hint}
          </Text>
        </View>
      ) : (
        <View style={styles.readout}>
          <Text style={[styles.details, { color: colors.textSecondary }]}>
            {hint}. Tap the map to start, or:
          </Text>
          <BarButton
            label={locating ? 'Finding you…' : 'Start at my location'}
            onPress={builder.startHere}
            disabled={locating || searching}
          />
        </View>
      )}
      {!started && fixWarning && (
        <Text style={[styles.message, { color: colors.warning }]}>{fixWarning}</Text>
      )}

      {searching && (
        <View style={styles.messageRow} accessibilityLiveRegion="polite">
          <ActivityIndicator size="small" color={colors.accent} />
          <Text style={[styles.message, { color: colors.textSecondary }]}>Following paths…</Text>
        </View>
      )}
      {problem && (
        <View style={styles.messageRow}>
          <Text accessibilityRole="alert" style={[styles.message, { color: colors.warning }]}>
            {problem}
          </Text>
          {builder.canGoStraight && (
            <BarButton
              label={started ? 'Straight line' : 'Start there'}
              onPress={builder.straightInstead}
            />
          )}
        </View>
      )}

      <View style={styles.actions}>
        <BarButton label="Undo" onPress={builder.undo} disabled={!builder.canUndo} />
        <BarButton
          label="Back to start"
          onPress={builder.backToStart}
          disabled={points.length < 2 || searching}
        />
        <BarButton label="Close" onPress={builder.close} />
        <BarButton
          label="Save"
          accent
          onPress={() => setSaveOpen(true)}
          disabled={points.length < 2 || searching}
        />
      </View>

      {saveOpen && (
        <SaveRouteSheet
          summary={total}
          customCategories={usedCustomCategories(savedRoutes)}
          onClose={() => setSaveOpen(false)}
          onSave={onSave}
        />
      )}
    </View>
  );
}

function BarButton({
  label,
  onPress,
  disabled = false,
  accent = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  accent?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.button,
        accent
          ? { backgroundColor: colors.accent }
          : { borderColor: colors.border, borderWidth: StyleSheet.hairlineWidth },
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      <Text style={[styles.buttonText, { color: accent ? colors.accentText : colors.textPrimary }]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    bottom: spacing.xl,
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  readout: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    minHeight: touchTarget.min,
  },
  km: {
    ...typography.displayLarge,
    fontVariant: ['tabular-nums'],
  },
  details: {
    ...typography.bodySmall,
    flexShrink: 1,
    fontVariant: ['tabular-nums'],
  },
  messageRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  message: {
    ...typography.bodySmall,
    flexShrink: 1,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  button: {
    paddingHorizontal: spacing.md,
    borderRadius: radii.full,
    minHeight: touchTarget.min,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: {
    ...typography.dataSmall,
  },
  disabled: {
    opacity: 0.4,
  },
  pressed: {
    opacity: 0.6,
  },
});
