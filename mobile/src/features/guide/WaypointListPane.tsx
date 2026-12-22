/**
 * Waypoint list pane — a datasheet.
 *
 * Rows are ordered by cumulative distance and show type, name, and either a
 * plain km (no GPS) or a signed, unit-aware distance-from-me ("12.4 km ahead" /
 * "3.1 km behind") once a fix is available. A sticky row of category filter
 * chips scopes the list by family (water / camp / town / shelter / all), and a
 * "scroll to me" button jumps to the hiker's position within the filtered list.
 *
 * Waypoints the hiker has ticked as resupply stops carry a "Resupply" pill, and
 * a "Planned" chip reduces the list to the plan — but only once a plan exists
 * (see `usePlannedResupplyIds`; null means nothing is planned, not everything).
 *
 * Water waypoints also carry a freshness-ranked status chip ("Flowing · 3d")
 * when the comment cache holds recent reports — see `water-aggregate` for the
 * ranking and `use-water-status` for the read.
 *
 * The trail's OpenStreetMap points of interest are interleaved between the
 * waypoints at their own kilometre (see `list-rows`), badged "OSM" and scoped by
 * the same chips through `poiCategoriesForFamily`. They stay a separate kind of
 * row throughout — no favourite, no water status, no comments — and the list
 * carries the OSM credit line as a footer whenever one is on screen.
 *
 * Once there is a fix, the list opens on what is still ahead: rows the hiker
 * has already passed are folded behind a "Show N previous" button at the top
 * (and folded again with "Hide previous"). Without a fix nothing is behind, so
 * the whole trail is listed.
 *
 * The rows on screen are also this pane's contribution to the guide's shared
 * focus window (see guide-focus): leaving the list reports the km range they
 * span, and arriving scrolls to the first row in the incoming range.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type FlatList, Pressable, StyleSheet, Text, View, type ListViewToken } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatDistance, formatElevation } from '@lib/format-distance';
import { OSM_ATTRIBUTION, poiRouteKey } from '@lib/poi-display';
import { useTheme } from '../../theme';
import { glyphSizes, radii, spacing, typography } from '../../tokens';
import { useSettingsStore } from '../../state/settings-store';
import { useFavoritesStore } from '../../state/favorites-store';
import { usePlannedResupplyIds } from '../plan/use-planned-resupply';
import { usePlanRoute } from '../plan/use-plan-route';
import { selectPlan, usePlansStore } from '../../state/plans-store';
import type { TrailJson } from '../../services/trail-loader';
import { useGuide } from './GuideContext';
import { useGuidePaneFocus } from './GuideFocusContext';
import { firstIndexInFocus, focusFromItems, type FocusWindow } from './guide-focus';
import { orderedWaypoints } from './guide-trail';
import { ScreenFlatList } from '../../navigation/ScreenScrollView';
import { interleaveListRows, rowKm, rowsAhead, toWaypointRows, type ListRow } from './list-rows';
import { PoiRow } from './PoiRow';
import { OffTrailBadge, offTrailA11y } from './OffTrailBadge';
import { useVisiblePois } from './use-visible-pois';
import { useGuidePositionContext } from './GuidePositionContext';
import { useWaterStatus } from './use-water-status';
import {
  hikerReportLine,
  isPlaceOffTrail,
  isWaterFamily,
  waterStatusMeta,
  placeOffTrailMeters,
} from './waypoint-detail';
import {
  formatWaterStatusChip,
  waterStatusAccessibilityLabel,
  type WaterAggregate,
} from './water-aggregate';
import {
  FILTER_FAMILIES,
  formatSignedDistance,
  matchesFamily,
  matchesPoiFamily,
  type WaypointFamily,
} from './waypoint-filters';
import { waypointTypeLabel } from '@lib/waypoint-taxonomy';

type Waypoint = TrailJson['waypoints'][number];

/** ", reported by Jo · 12 Oct" for a screen reader, on another hiker's pin. */
function reportedA11y(waypoint: Waypoint, nowMs: number): string {
  const line = hikerReportLine(waypoint, nowMs);
  return line ? `, ${line.toLowerCase().replace(' · ', ', ')}` : '';
}

/**
 * What a screen reader says for a row: everything it shows, in the order a
 * hiker wants it. A pressable's own label replaces its children's, so a row
 * labelled only by its name never said how far the water was, or that it was dry.
 */
function rowA11yLabel(
  waypoint: Waypoint,
  row: {
    units: 'km' | 'mi';
    currentKm: number | null;
    offLine: boolean;
    offTrailM: number | null | undefined;
    favorite: boolean;
    planned: boolean;
    water: WaterAggregate | null;
  },
): string {
  const { units, currentKm, offLine } = row;
  const km = waypoint.totalDistance ?? 0;
  const parts = [
    `Open ${waypoint.name}`,
    waypointTypeLabel(waypoint.type),
    currentKm != null
      ? formatSignedDistance(km - currentKm, units, { offLine }).label
      : `at ${formatDistance(km, units)}`,
  ];
  let label = parts.join(', ') + offTrailA11y(row.offTrailM, units);
  if (row.water) {
    const status = waterStatusAccessibilityLabel(row.water);
    label += `, ${status[0].toLowerCase()}${status.slice(1)}`;
  }
  if (row.planned) label += ', planned resupply stop';
  if (row.favorite) label += ', favorite';
  if (waypoint.elevation != null) {
    label += `, elevation ${formatElevation(waypoint.elevation, units)}`;
  }
  return label + reportedA11y(waypoint, Date.now());
}

export function WaypointListPane({ trail }: { trail: TrailJson }) {
  const { colors } = useTheme();
  // The pane runs to the bottom of the window (edge-to-edge), so the floating
  // button sits above the navigation bar, as the list's last row does.
  const { bottom: bottomInset } = useSafeAreaInsets();
  const { trailId } = useGuide();
  const router = useRouter();
  const units = useSettingsStore((s) => s.units);
  const { currentKm, status } = useGuidePositionContext();
  const hikerOffTrail = status === 'off-trail';
  const favoriteIds = useFavoritesStore((s) => s.byTrail[trailId]);
  // Null until the hiker has chosen resupply stops — no pill, no Planned chip.
  // Read off the route as planned, as the map, profile and strip read it, so a
  // town a taken alternate bypasses is not "Planned" here and unringed there.
  const { trail: plannedRouteTrail } = usePlanRoute(usePlansStore(selectPlan(trailId)));
  const plannedIds = usePlannedResupplyIds(trailId, plannedRouteTrail);
  // Freshness-ranked water verdicts, keyed by the *bundled* waypoint id (the id
  // comments are filed against; legacy waypoints without one carry no reports).
  const waterByWaypoint = useWaterStatus(trailId);
  const [family, setFamily] = useState<WaypointFamily>('all');
  // Rows behind the hiker stay folded until asked for.
  const [showPrevious, setShowPrevious] = useState(false);
  const listRef = useRef<FlatList<ListRow>>(null);
  // Already filtered by the global POI switches; the chips narrow it further.
  const visiblePois = useVisiblePois(trail);

  const favoriteSet = useMemo(() => new Set(favoriteIds ?? []), [favoriteIds]);
  // How far each waypoint sits off the line, once per trail: a lodging 2 km
  // off the route is never "Here" just because its km is.
  const placeOffTrailM = useMemo(() => placeOffTrailMeters(trail).byWaypoint, [trail]);

  const chips = useMemo(
    () => FILTER_FAMILIES.filter((f) => f.value !== 'planned' || plannedIds != null),
    [plannedIds],
  );

  // The Planned chip can vanish under the hiker (clearing the plan from the Plan
  // screen). Derive the effective family rather than resetting state in an
  // effect, so the list never renders one frame filtered to nothing.
  const activeFamily: WaypointFamily = family === 'planned' && plannedIds == null ? 'all' : family;

  const allRows = useMemo(() => {
    const waypointRows = toWaypointRows(orderedWaypoints(trail)).filter((row) =>
      matchesFamily(
        row.waypoint.type,
        activeFamily,
        favoriteSet.has(row.key),
        plannedIds?.has(row.key) ?? false,
      ),
    );
    // A POI row is never a favourite, so the 'favorites' chip drops them all —
    // `poiCategoriesForFamily` already says so, via `matchesPoiFamily`.
    const pois = visiblePois.filter((poi) => matchesPoiFamily(poi.category, activeFamily));
    return interleaveListRows(waypointRows, pois);
  }, [trail, activeFamily, favoriteSet, plannedIds, visiblePois]);

  // What the hiker has already walked past, within the active filter.
  const ahead = useMemo(() => rowsAhead(allRows, currentKm), [allRows, currentKm]);
  const passedCount = ahead.passedCount;
  const data = showPrevious ? allRows : ahead.rows;

  const hasPoiRows = useMemo(() => data.some((row) => row.kind === 'poi'), [data]);

  // --- scrollToIndex, and its retry ------------------------------------------
  // scrollToIndex can fire before variable-height rows are measured. The retry
  // re-issues the request as it was made (the same `viewPosition` and
  // `animated`), against the rows on screen when it runs — not those of the
  // render that scheduled it — and is cancelled on unmount.
  const scrollRequestRef = useRef<{ index: number; viewPosition: number; animated: boolean }>(null);
  const dataLengthRef = useRef(data.length);
  useEffect(() => {
    dataLengthRef.current = data.length;
  }, [data.length]);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    },
    [],
  );
  const scrollToRow = useCallback((index: number, viewPosition: number, animated: boolean) => {
    scrollRequestRef.current = { index, viewPosition, animated };
    listRef.current?.scrollToIndex({ index, viewPosition, animated });
  }, []);
  const onScrollToIndexFailed = useCallback(
    (info: { index: number; averageItemLength: number }) => {
      const request = scrollRequestRef.current;
      const { viewPosition, animated } =
        request?.index === info.index ? request : { viewPosition: 0.3, animated: true };
      // Nudge to an offset estimate, then retry once layout settles.
      listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated });
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null;
        if (dataLengthRef.current > info.index) {
          listRef.current?.scrollToIndex({ index: info.index, viewPosition, animated });
        }
      }, 120);
    },
    [],
  );

  const openWaypoint = useCallback(
    (id: string) => {
      router.push({
        pathname: '/guide/[trailId]/waypoint/[waypointId]',
        params: { trailId, waypointId: id },
      });
    },
    [router, trailId],
  );

  const openPoi = useCallback(
    (poiKey: string) => {
      router.push({
        pathname: '/guide/[trailId]/poi/[poiKey]',
        params: { trailId, poiKey },
      });
    },
    [router, trailId],
  );

  // First row at/after the hiker — the scroll-to-me target within the filter.
  const currentIndex = useMemo(() => {
    if (currentKm == null) return -1;
    const idx = data.findIndex((row) => row.km >= currentKm);
    return idx === -1 ? data.length - 1 : idx;
  }, [data, currentKm]);

  const scrollToMe = useCallback(() => {
    if (currentIndex < 0) return;
    scrollToRow(currentIndex, 0.3, true);
  }, [currentIndex, scrollToRow]);

  // --- Pane focus ----------------------------------------------------------
  // The rows currently on screen, tracked through FlatList's viewability
  // callback. `onViewableItemsChanged` must keep one identity for the list's
  // lifetime (FlatList throws otherwise).
  const visibleItemsRef = useRef<ListRow[]>([]);
  // Optional-chained: the pane only ever reads distances off the rows, so a
  // trail handed in without track geometry still lists fine (focusFromItems
  // falls back to the last row's distance when it has no total to clamp to).
  const totalKm = trail.track?.totalDistance || 0;

  // A lazy state initialiser, not a ref: state is created once and never
  // replaced, which is the identity guarantee FlatList wants, and unlike
  // `useRef(fn).current` it isn't a ref read during render.
  const [onViewableItemsChanged] = useState(() => {
    return ({ viewableItems }: { viewableItems: ListViewToken[] }) => {
      visibleItemsRef.current = viewableItems
        .map((token) => token.item as ListRow)
        .filter((item): item is ListRow => item != null);
    };
  });

  const scrollToFocus = useCallback(
    (rows: readonly ListRow[], focus: FocusWindow) => {
      const index = firstIndexInFocus(rows, focus, rowKm);
      if (index < 0) return;
      // Not animated: this lands while the pane is being revealed, and an
      // animated scroll from the old offset would be a distracting fly-past.
      scrollToRow(index, 0, false);
    },
    [scrollToRow],
  );

  // A focus that reaches back into the folded rows (the hiker was looking
  // behind themselves on the map or profile) unfolds them first, then scrolls
  // once the list has re-rendered with them in it.
  const pendingFocusRef = useRef<FocusWindow | null>(null);
  useEffect(() => {
    const focus = pendingFocusRef.current;
    if (!focus || !showPrevious) return;
    pendingFocusRef.current = null;
    scrollToFocus(data, focus);
  }, [data, showPrevious, scrollToFocus]);

  // `useGuidePaneFocus` re-reads these handlers on every render, so `apply` can
  // close over `data` directly rather than mirroring it into a ref.
  useGuidePaneFocus('list', {
    capture: () => focusFromItems(visibleItemsRef.current, totalKm, undefined, rowKm),
    apply: (focus) => {
      if (!showPrevious && passedCount > 0 && focus.startKm <= allRows[passedCount - 1].km) {
        pendingFocusRef.current = focus;
        setShowPrevious(true);
        return;
      }
      scrollToFocus(data, focus);
    },
  });

  // One renderItem and one separator type for the list's lifetime: an inline
  // separator was a new component type every render, so every separator
  // remounted on every GPS fix.
  const renderItem = useCallback(
    ({ item: row }: { item: ListRow }) => {
      if (row.kind === 'poi') {
        return (
          <PoiRow
            poi={row.poi}
            units={units}
            currentKm={currentKm}
            hikerOffTrail={hikerOffTrail}
            onPress={() => openPoi(poiRouteKey(row.poi))}
          />
        );
      }
      const waypoint = row.waypoint;
      const offTrailM = placeOffTrailM.get(waypoint);
      const shown = {
        units,
        currentKm,
        offLine: hikerOffTrail || isPlaceOffTrail(offTrailM),
        offTrailM,
        favorite: favoriteSet.has(row.key),
        planned: plannedIds?.has(row.key) ?? false,
        water:
          waypoint.id && isWaterFamily(waypoint.type)
            ? (waterByWaypoint.get(waypoint.id) ?? null)
            : null,
      };
      return (
        <Pressable
          onPress={() => openWaypoint(row.key)}
          accessibilityRole="button"
          accessibilityLabel={rowA11yLabel(waypoint, shown)}
          style={({ pressed }) => pressed && styles.pressed}
        >
          <WaypointRow
            waypoint={waypoint}
            reportedBy={hikerReportLine(waypoint, Date.now())}
            {...shown}
          />
        </Pressable>
      );
    },
    [
      units,
      currentKm,
      hikerOffTrail,
      placeOffTrailM,
      openPoi,
      openWaypoint,
      favoriteSet,
      plannedIds,
      waterByWaypoint,
    ],
  );

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      {/* Sticky category filter chips */}
      <View
        style={[
          styles.filterBar,
          { backgroundColor: colors.background, borderBottomColor: colors.border },
        ]}
      >
        {chips.map((f) => {
          const active = f.value === activeFamily;
          return (
            <Pressable
              key={f.value}
              onPress={() => setFamily(f.value)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[
                styles.chip,
                { borderColor: colors.border },
                active && { backgroundColor: colors.accent, borderColor: colors.accent },
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  { color: active ? colors.accentText : colors.textSecondary },
                ]}
              >
                {f.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <ScreenFlatList
        ref={listRef}
        data={data}
        keyExtractor={(row) => row.key}
        onViewableItemsChanged={onViewableItemsChanged}
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={styles.content}
        renderItem={renderItem}
        // Variable-height rows (POI rows, chips and water status come and go),
        // so there is no fixed `getItemLayout` to give.
        ItemSeparatorComponent={RowSeparator}
        // Rows the hiker has passed are folded until this is pressed.
        ListHeaderComponent={
          passedCount > 0 ? (
            <Pressable
              onPress={() => setShowPrevious((shown) => !shown)}
              accessibilityRole="button"
              accessibilityState={{ expanded: showPrevious }}
              style={({ pressed }) => [
                styles.previousButton,
                { borderColor: colors.border },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.previousButtonText, { color: colors.accent }]}>
                {showPrevious ? 'Hide previous' : `Show ${passedCount} previous`}
              </Text>
            </Pressable>
          ) : undefined
        }
        ListEmptyComponent={
          <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
            {passedCount > 0
              ? 'Nothing ahead matches this filter.'
              : activeFamily === 'favorites'
                ? 'No favorites yet. Tap the heart on a waypoint to save it here.'
                : activeFamily === 'planned'
                  ? 'No planned resupply stops. Choose them from the Plan screen.'
                  : 'No waypoints match this filter.'}
          </Text>
        }
        // The credit line rides with the rows: it only owes OSM a mention when
        // OSM data is actually on screen.
        ListFooterComponent={
          hasPoiRows ? (
            <Text style={[styles.footerText, { color: colors.textSecondary }]}>
              {`Rows marked OSM are OpenStreetMap points of interest · ${OSM_ATTRIBUTION}`}
            </Text>
          ) : undefined
        }
        onScrollToIndexFailed={onScrollToIndexFailed}
      />

      {/* Scroll to my position */}
      {currentIndex >= 0 && (
        <Pressable
          onPress={scrollToMe}
          accessibilityRole="button"
          accessibilityLabel="Scroll to my position"
          style={({ pressed }) => [
            styles.scrollToMe,
            { bottom: spacing.xl + bottomInset },
            { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[styles.scrollIcon, { color: colors.gps }]}>⦿</Text>
        </Pressable>
      )}
    </View>
  );
}

/** The hairline between rows; module-level so its type never changes. */
function RowSeparator() {
  const { colors } = useTheme();
  return <View style={[styles.separator, { backgroundColor: colors.border }]} />;
}

function WaypointRow({
  waypoint,
  units,
  currentKm,
  offLine,
  offTrailM,
  favorite,
  planned,
  reportedBy,
  water,
}: {
  waypoint: Waypoint;
  units: 'km' | 'mi';
  currentKm: number | null;
  /** The hiker or the waypoint is off the trail: level is not "Here". */
  offLine: boolean;
  /** How far the place is from the trail line; badged when it is a walk off it. */
  offTrailM: number | null | undefined;
  favorite: boolean;
  /** A ticked resupply stop — only ever true once a plan exists. */
  planned: boolean;
  /** "Reported by Jo · 12 Oct" on another hiker's shared waypoint, else null. */
  reportedBy: string | null;
  /** Aggregated water verdict, for water waypoints with recent reports. */
  water?: WaterAggregate | null;
}) {
  const { colors } = useTheme();
  const wpKm = waypoint.totalDistance ?? 0;

  // With a fix: signed distance from me. Without: the plain cumulative km.
  const signed =
    currentKm != null ? formatSignedDistance(wpKm - currentKm, units, { offLine }) : null;

  return (
    <View style={styles.row}>
      <View style={styles.rowMain}>
        <Text style={[styles.type, { color: colors.accent }]} numberOfLines={1}>
          {waypointTypeLabel(waypoint.type)}
        </Text>
        <View style={styles.nameRow}>
          <Text style={[styles.name, { color: colors.textPrimary }]} numberOfLines={1}>
            {waypoint.name}
          </Text>
          {favorite && (
            <Text
              accessibilityLabel="Favorite"
              style={[styles.favoriteBadge, { color: colors.waypointFavorite }]}
            >
              ♥
            </Text>
          )}
          {planned && (
            <View style={[styles.plannedPill, { borderColor: colors.resupplyPlanned }]}>
              <Text style={[styles.plannedPillText, { color: colors.resupplyPlanned }]}>
                Resupply
              </Text>
            </View>
          )}
          {water && <WaterStatusChip aggregate={water} />}
        </View>
        {reportedBy && (
          <Text style={[styles.reportedBy, { color: colors.textSecondary }]} numberOfLines={1}>
            {reportedBy}
          </Text>
        )}
      </View>
      <View style={styles.rowMeta}>
        {signed ? (
          <Text
            style={[
              styles.distance,
              { color: signed.direction === 'behind' ? colors.textSecondary : colors.textPrimary },
            ]}
          >
            {signed.label}
          </Text>
        ) : (
          <Text style={[styles.distance, { color: colors.textPrimary }]}>
            {formatDistance(wpKm, units)}
          </Text>
        )}
        <OffTrailBadge metres={offTrailM} units={units} />
        {waypoint.elevation != null && (
          <Text style={[styles.elevation, { color: colors.textSecondary }]}>
            {formatElevation(waypoint.elevation, units)}
          </Text>
        )}
      </View>
    </View>
  );
}

/**
 * The aggregated water verdict as an inline chip — status label plus how stale
 * the winning report is ("Flowing · 3d"). Outlined rather than filled (the same
 * treatment the waypoint detail screen gives a single report's badge) so the
 * status colour reads without competing with the row's name.
 */
function WaterStatusChip({ aggregate }: { aggregate: WaterAggregate }) {
  const { colors } = useTheme();
  const color = colors[waterStatusMeta(aggregate.status).colorToken];
  return (
    <View
      accessible
      accessibilityLabel={waterStatusAccessibilityLabel(aggregate)}
      style={[styles.waterChip, { borderColor: color }]}
    >
      <Text style={[styles.waterChipText, { color }]} numberOfLines={1}>
        {formatWaterStatusChip(aggregate)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  filterBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipText: {
    ...typography.dataSmall,
  },
  content: {
    padding: spacing.lg,
  },
  previousButton: {
    alignSelf: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    marginBottom: spacing.sm,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  previousButtonText: {
    ...typography.dataSmall,
  },
  emptyText: {
    ...typography.bodySmall,
    paddingVertical: spacing.xl,
    textAlign: 'center',
  },
  footerText: {
    ...typography.caption,
    paddingTop: spacing.lg,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.md,
    gap: spacing.md,
    borderRadius: radii.sm,
  },
  rowMain: {
    flex: 1,
    gap: spacing.xs,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  favoriteBadge: {
    fontSize: glyphSizes.xs,
  },
  reportedBy: {
    ...typography.caption,
  },
  plannedPill: {
    flexShrink: 0,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.full,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  plannedPillText: {
    ...typography.caption,
    fontWeight: '600',
  },
  waterChip: {
    flexShrink: 0,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.full,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  waterChipText: {
    ...typography.caption,
    fontWeight: '600',
  },
  rowMeta: {
    alignItems: 'flex-end',
    gap: spacing.xs,
  },
  type: {
    ...typography.titleSmall,
  },
  name: {
    ...typography.body,
    flexShrink: 1,
  },
  distance: {
    ...typography.dataSmall,
  },
  elevation: {
    ...typography.caption,
  },
  scrollToMe: {
    position: 'absolute',
    bottom: spacing.xl,
    right: spacing.lg,
    width: 44,
    height: 44,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollIcon: {
    fontSize: glyphSizes.lg,
  },
  pressed: {
    opacity: 0.6,
  },
});
