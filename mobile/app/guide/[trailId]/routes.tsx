/**
 * Routes screen — the trail's saved custom routes.
 *
 * Lists each saved route with its type (day, alternate, …) and denormalized
 * stats (unit-aware distance + ascent), lets the hiker activate one (overlaid on the map + highlighted on
 * the elevation profile via the routes store) or clear the active route, and
 * delete a route with confirmation. Routes are BUILT on the map pane (Draw
 * route); this screen only manages the saved set.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { formatDistance, formatElevation, type DistanceUnit } from '@lib/format-distance';
import { useTheme } from '../../../src/theme';
import { radii, spacing, typography } from '../../../src/tokens';
import { useSettingsStore } from '../../../src/state/settings-store';
import { useGuide } from '../../../src/features/guide/GuideContext';
import { routeCategoryLabel } from '../../../src/features/routes/route-category';
import { useRoutesStore } from '../../../src/features/routes/routes-store';
import type { Route } from '../../../src/db/routes-repo';
import { ScreenScrollView } from '../../../src/navigation/ScreenScrollView';

export default function RoutesScreen() {
  const { colors } = useTheme();
  const { trailId } = useGuide();
  const units = useSettingsStore((s) => s.units);
  const router = useRouter();

  const routes = useRoutesStore((s) => s.byTrail[trailId]);
  const activeId = useRoutesStore((s) => s.activeIdByTrail[trailId]) ?? null;
  const hydrate = useRoutesStore((s) => s.hydrate);
  const activate = useRoutesStore((s) => s.activate);
  const remove = useRoutesStore((s) => s.remove);

  // A failed load keeps the screen from sitting empty forever; a failed
  // show/hide/delete says so instead of doing nothing.
  // Tagged with the trail it is about, so another guide's failure never shows.
  const [failedTrail, setFailedTrail] = useState<string | null>(null);
  const loadError = failedTrail === trailId;
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(() => {
    hydrate(trailId).catch(() => setFailedTrail(trailId));
  }, [hydrate, trailId]);

  useEffect(load, [load]);

  const retryLoad = () => {
    setFailedTrail(null);
    load();
  };

  const runAction = (action: Promise<void>, failure: string) => {
    setActionError(null);
    action.catch(() => setActionError(failure));
  };

  const confirmDelete = (route: Route) => {
    Alert.alert('Delete route', `Delete “${route.name}”? This can’t be undone.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () =>
          runAction(remove(trailId, route.id), `Couldn’t delete “${route.name}”. Try again.`),
      },
    ]);
  };

  if (routes === undefined) {
    return (
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        {loadError && (
          <View style={styles.empty}>
            <Text style={[styles.emptyHint, { color: colors.danger }]}>
              Couldn’t load your routes.
            </Text>
            <Pressable
              onPress={retryLoad}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.emptyButton,
                { backgroundColor: colors.accent },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.emptyButtonText, { color: colors.accentText }]}>Retry</Text>
            </Pressable>
          </View>
        )}
      </View>
    );
  }

  return (
    <ScreenScrollView
      style={[styles.root, { backgroundColor: colors.background }]}
      contentContainerStyle={styles.content}
    >
      {actionError && (
        <Text accessibilityRole="alert" style={[styles.notice, { color: colors.danger }]}>
          {actionError}
        </Text>
      )}
      {routes.length === 0 ? (
        <View style={styles.empty}>
          <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>No routes yet</Text>
          <Text style={[styles.emptyHint, { color: colors.textSecondary }]}>
            Open the map and tap the ✎ button to draw a route along the trail, along mapped paths or
            in straight lines, then save it here.
          </Text>
          <Pressable
            onPress={() => router.back()}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.emptyButton,
              { backgroundColor: colors.accent },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.emptyButtonText, { color: colors.accentText }]}>Go to map</Text>
          </Pressable>
        </View>
      ) : (
        routes.map((route) => {
          const active = route.id === activeId;
          return (
            <View
              key={route.id}
              style={[
                styles.card,
                {
                  backgroundColor: colors.surface,
                  borderColor: active ? colors.warning : colors.border,
                },
              ]}
            >
              <Pressable
                onPress={() =>
                  runAction(
                    activate(trailId, active ? null : route.id),
                    active
                      ? `Couldn’t hide “${route.name}”. Try again.`
                      : `Couldn’t show “${route.name}” on the map. Try again.`,
                  )
                }
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={active ? `Hide ${route.name}` : `Show ${route.name} on map`}
                style={({ pressed }) => [styles.cardMain, pressed && styles.pressed]}
              >
                <View style={styles.cardHead}>
                  <Text style={[styles.name, { color: colors.textPrimary }]} numberOfLines={1}>
                    {route.name}
                  </Text>
                  {active && (
                    <View style={[styles.activeBadge, { backgroundColor: colors.warning }]}>
                      <Text style={[styles.activeBadgeText, { color: colors.warningText }]}>
                        On map
                      </Text>
                    </View>
                  )}
                </View>
                <Text style={[styles.stats, { color: colors.textSecondary }]}>
                  {routeStats(route, units)}
                </Text>
                {route.offTrailPoints > 0 && (
                  <Text style={[styles.notice, { color: colors.warning }]}>
                    {offTrailNotice(route.offTrailPoints)}
                  </Text>
                )}
              </Pressable>

              <Pressable
                onPress={() => confirmDelete(route)}
                accessibilityRole="button"
                accessibilityLabel={`Delete ${route.name}`}
                hitSlop={spacing.sm}
                style={({ pressed }) => [styles.delete, pressed && styles.pressed]}
              >
                <Text style={[styles.deleteText, { color: colors.danger }]}>Delete</Text>
              </Pressable>
            </View>
          );
        })
      )}
    </ScreenScrollView>
  );
}

/** "Day · 12.3 km · ↑ 480 m", the climb left out or qualified where it is not known. */
function routeStats(route: Route, units: DistanceUnit): string {
  const climb = `↑ ${formatElevation(route.ascentM, units)}`;
  return [
    routeCategoryLabel(route),
    formatDistance(route.totalKm, units),
    !route.climbPartial ? climb : route.ascentM > 0 ? `${climb} (trail only)` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * A data update redrew the trail and some of the route's on-trail points are
 * no longer on it: they are kept where they were, joined by straight lines.
 */
function offTrailNotice(count: number): string {
  const points = count === 1 ? '1 point is' : `${count} points are`;
  return `The trail data changed since this route was drawn; ${points} no longer on the trail.`;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.md },

  empty: {
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.xxl,
  },
  emptyTitle: { ...typography.displaySmall },
  emptyHint: { ...typography.bodySmall, textAlign: 'center' },
  emptyButton: {
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderRadius: radii.full,
    marginTop: spacing.sm,
  },
  emptyButtonText: { ...typography.titleSmall },

  card: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    gap: spacing.md,
  },
  cardMain: { flex: 1, gap: spacing.xs },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  name: { ...typography.titleSmall, flexShrink: 1 },
  activeBadge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.full,
  },
  activeBadgeText: { ...typography.caption, fontWeight: '700' },
  stats: { ...typography.bodySmall, fontVariant: ['tabular-nums'] },
  notice: { ...typography.bodySmall },
  delete: { paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  deleteText: { ...typography.titleSmall },
  pressed: { opacity: 0.6 },
});
