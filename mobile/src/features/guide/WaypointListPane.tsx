/**
 * Waypoint list pane — the trail as a list of places and the ground between them.
 *
 * Rows are ordered by cumulative distance. Each leads with the map's glyph for
 * the place and its name, then shows its type and either a plain km (no GPS) or
 * a signed, unit-aware distance-from-me ("12.4 km ahead" / "3.1 km behind") once
 * a fix is available, and the walk to it from the waypoint row above
 * (`list-legs`). A sticky row of category filter chips scopes the list by family
 * (water / camp / town / shelter / all), a search button narrows it by name, and
 * a "scroll to me" button jumps to the hiker's position within the filtered list.
 *
 * Pinned over the list is the whole trail's profile (`ListProfileStrip`): it
 * shows which stretch the rows on screen cover and scrolls the list to any other.
 *
 * A row's tap opens the waypoint screen; its chevron opens the row in place, to
 * the next water, food and bed after it and the way to it on the map and the
 * profile. "Measure from here" makes it the anchor: every row then says how far
 * it is from that place, in place of its leg and its distance from the hiker.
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
 * row throughout — no favourite, no water status, no comments, no part in the
 * legs — and the list carries the OSM credit line as a footer whenever one is on
 * screen.
 *
 * Once there is a fix, the list opens on what is still ahead: rows the hiker
 * has already passed are folded behind a "Show N previous" button at the top
 * (and folded again with "Hide previous"). Without a fix nothing is behind, so
 * the whole trail is listed; nor is anything folded during a name search, which
 * is asking for a place wherever it is.
 *
 * The rows on screen are also this pane's contribution to the guide's shared
 * focus window (see guide-focus): leaving the list reports the km range they
 * span, and arriving scrolls to the first row in the incoming range.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type ListViewToken } from 'react-native';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { trailHasElevation } from '@lib/elevation-backfill';
import { formatDistance, formatElevation } from '@lib/format-distance';
import { filterByName, nameQuery } from '@lib/name-filter';
import { OSM_ATTRIBUTION, poiDisplayName, poiRouteKey } from '@lib/poi-display';
import { routeBreakStarts } from '@lib/route-breaks';
import type { TrailPOI } from '@lib/trail-types';
import {
  BEHIND_NEED_LABELS,
  LEVEL_NEED_LABELS,
  NEXT_NEED_LABELS,
  nextPlaces,
  type NextNeed,
  type PlaceAt,
} from '@lib/waypoint-legs';
import { useTheme } from '../../theme';
import { glyphSizes, radii, spacing, touchTarget, typography } from '../../tokens';
import { useSettingsStore } from '../../state/settings-store';
import { useFavoritesStore } from '../../state/favorites-store';
import { usePlannedResupplyIds } from '../plan/use-planned-resupply';
import { usePlanRoute } from '../plan/use-plan-route';
import { PlanFilterInput } from '../plan/PlanFilterInput';
import { selectPlan, usePlansStore } from '../../state/plans-store';
import type { TrailJson } from '../../services/trail-loader';
import { useGuide } from './GuideContext';
import { useGuidePaneFocus, useOptionalGuideFocus } from './GuideFocusContext';
import { firstIndexInFocus, focusFromItems, type FocusWindow } from './guide-focus';
import { orderedWaypoints } from './guide-trail';
import { ScreenFlatList } from '../../navigation/ScreenScrollView';
import {
  anchorDelta,
  kmFromAnchor,
  legLine,
  legsByRow,
  shortDistance,
  type RowLine,
} from './list-legs';
import {
  interleaveListRows,
  PASSED_TOLERANCE_KM,
  rowKm,
  rowsAhead,
  toWaypointRows,
  type ListRow,
} from './list-rows';
import { rowsRange, stepRowIndex } from './list-strip';
import { ListProfileStrip } from './ListProfileStrip';
import { mapPointOf } from './map-target';
import { MeasureBar } from './MeasureBar';
import { PoiRow } from './PoiRow';
import { offTrailA11y } from './OffTrailBadge';
import { useRowScroll } from './use-row-scroll';
import { useVisiblePois } from './use-visible-pois';
import { useGuidePositionContext } from './GuidePositionContext';
import { useWaterStatus } from './use-water-status';
import { createVisibleRange } from './visible-range';
import { recordedWaterSuffix } from './water-chip';
import {
  hikerReportLine,
  isPlaceOffTrail,
  isWaterFamily,
  placeOffTrailMeters,
} from './waypoint-detail';
import { waterStatusAccessibilityLabel, type WaterAggregate } from './water-aggregate';
import {
  FILTER_FAMILIES,
  formatSignedDistance,
  matchesFamily,
  matchesPoiFamily,
  type WaypointFamily,
} from './waypoint-filters';
import { ownWaterText, placeKindLabel } from '@lib/recorded-water';
import { WaypointRow } from './WaypointRow';
import { WaypointRowDetails, type NextPlaceLine } from './WaypointRowDetails';

type Waypoint = TrailJson['waypoints'][number];

/** One identity, so a trail without a display track does not redraw the strip. */
const NO_POINTS: TrailJson['track']['displayPoints'] = [];

/** "Reported by Jo · 12 Oct", as of now, on another hiker's pin; else null. */
function reportLine(waypoint: Waypoint): string | null {
  return hikerReportLine(waypoint, Date.now());
}

/** ", reported by Jo · 12 Oct" for a screen reader, on another hiker's pin. */
function reportedA11y(waypoint: Waypoint): string {
  const line = reportLine(waypoint);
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
    /** Its main figure and the line under it, as said aloud. */
    distance: string;
    leg: string | null;
    offTrailM: number | null | undefined;
    elevation: number | null;
    favorite: boolean;
    planned: boolean;
    water: WaterAggregate | null;
  },
): string {
  const { units } = row;
  const parts = [`Open ${waypoint.name}`, placeKindLabel(waypoint), row.distance];
  let label = parts.join(', ') + offTrailA11y(row.offTrailM, units);
  if (row.leg) label += `, ${row.leg}`;
  if (row.water) {
    const status = waterStatusAccessibilityLabel(row.water);
    label += `, ${status[0].toLowerCase()}${status.slice(1)}`;
  }
  if (row.planned) label += ', planned resupply stop';
  if (row.favorite) label += ', favorite';
  if (row.elevation != null) {
    label += `, elevation ${formatElevation(row.elevation, units)}`;
  }
  return label + reportedA11y(waypoint);
}

export function WaypointListPane({ trail }: { trail: TrailJson }) {
  const { colors } = useTheme();
  // The pane runs to the bottom of the window (edge-to-edge), so the floating
  // button sits above the navigation bar, as the list's last row does.
  const { bottom: bottomInset } = useSafeAreaInsets();
  const { trailId, direction } = useGuide();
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
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const searching = nameQuery(query) !== '';
  // Both by waypoint key, so they stay on their place through a filter change
  // and a direction flip (which renumbers every km); the anchor by trail too.
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [anchorAt, setAnchorAt] = useState<{ trailId: string; key: string } | null>(null);
  const guideFocus = useOptionalGuideFocus();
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

  // Every waypoint of the trail, whatever the filter shows.
  const orderedRows = useMemo(() => toWaypointRows(orderedWaypoints(trail)), [trail]);
  const familyRows = useMemo(
    () =>
      orderedRows.filter((row) =>
        matchesFamily(
          row.waypoint,
          activeFamily,
          favoriteSet.has(row.key),
          plannedIds?.has(row.key) ?? false,
        ),
      ),
    [orderedRows, activeFamily, favoriteSet, plannedIds],
  );

  const allRows = useMemo(() => {
    const waypointRows = filterByName(familyRows, query, (row) => row.waypoint.name);
    // A POI row is never a favourite, so the 'favorites' chip drops them all —
    // `poiCategoriesForFamily` already says so, via `matchesPoiFamily`.
    const pois = visiblePois.filter((poi) => matchesPoiFamily(poi.category, activeFamily));
    return interleaveListRows(waypointRows, filterByName(pois, query, poiDisplayName));
  }, [familyRows, query, activeFamily, visiblePois]);

  const trackPoints = trail.track?.displayPoints ?? NO_POINTS;
  // A route imported without heights stores 0 for each, and a climb of 0 m.
  const hasElevation = useMemo(
    () => trackPoints.length === 0 || trailHasElevation(trackPoints),
    [trackPoints],
  );

  // A search hides rows between the ones it finds, so a leg from the row above
  // would skip ground the list does not show.
  const legs = useMemo(
    () => (searching ? null : legsByRow(familyRows, hasElevation)),
    [searching, familyRows, hasElevation],
  );

  // What the hiker has already walked past, within the active filter.
  const ahead = useMemo(() => rowsAhead(allRows, currentKm), [allRows, currentKm]);
  const passedCount = searching ? 0 : ahead.passedCount;
  const data = showPrevious || searching ? allRows : ahead.rows;

  const anchorRow = useMemo(
    () =>
      anchorAt?.trailId === trailId
        ? (orderedRows.find((row) => row.key === anchorAt.key) ?? null)
        : null,
    [anchorAt, trailId, orderedRows],
  );

  const hasPoiRows = useMemo(() => data.some((row) => row.kind === 'poi'), [data]);

  // Every index below is into `data`; a different list (another filter, a
  // search, the passed rows unfolded, the other direction) is a new FlatList
  // from its own top. A GPS fix is not: the hiker keeps their place through one.
  const { listRef, scrollToRow, atTop, jumped, ...list } = useRowScroll(
    data,
    [trailId, direction, activeFamily, showPrevious, nameQuery(query)].join('|'),
  );

  const toggleRow = useCallback(
    (key: string) => setExpandedKey((open) => (open === key ? null : key)),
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
    (poi: TrailPOI) => {
      router.push({
        pathname: '/guide/[trailId]/poi/[poiKey]',
        params: { trailId, poiKey: poiRouteKey(poi) },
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
  const breaks = trail.track?.breaks;
  const breakStarts = useMemo(() => routeBreakStarts(breaks, 'displayPoints'), [breaks]);

  const [visibleRange] = useState(createVisibleRange);

  // A lazy state initialiser, not a ref: state is created once and never
  // replaced, which is the identity guarantee FlatList wants, and unlike
  // `useRef(fn).current` it isn't a ref read during render.
  const [onViewableItemsChanged] = useState(() => {
    return ({ viewableItems }: { viewableItems: ListViewToken[] }) => {
      visibleItemsRef.current = viewableItems
        .map((token) => token.item as ListRow)
        .filter((item): item is ListRow => item != null);
      visibleRange.set(rowsRange(visibleItemsRef.current));
    };
  });

  // An empty list reports nothing, so the last rows seen would stand.
  useEffect(() => {
    if (data.length > 0) return;
    visibleItemsRef.current = [];
    visibleRange.set(null);
  }, [data, visibleRange]);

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

  // Somewhere the list is not showing yet: a focus or a row that reaches back
  // into the folded rows (the hiker was looking behind themselves on the map or
  // profile, or scrubbed there), or a row the filter hides. The rows are brought
  // back first, and this scrolls once the list has re-rendered with them in it.
  const pendingFocusRef = useRef<{ focus: FocusWindow } | { key: string } | null>(null);
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    if ('key' in pending) {
      pendingFocusRef.current = null;
      const index = data.findIndex((row) => row.key === pending.key);
      if (index >= 0) scrollToRow(index, 0, false);
      return;
    }
    if (!showPrevious) return;
    pendingFocusRef.current = null;
    scrollToFocus(data, pending.focus);
  }, [data, showPrevious, scrollToFocus, scrollToRow]);

  // Where the list was when a search began, to go back to when it ends.
  const beforeSearchRef = useRef<string | null>(null);
  const searchFor = (text: string) => {
    const will = nameQuery(text) !== '';
    if (will && !searching) {
      const first = visibleItemsRef.current[0]?.key ?? null;
      // At the top there is nothing to go back to, and its header to keep in view.
      beforeSearchRef.current = first === data[0]?.key ? null : first;
    } else if (!will && searching && beforeSearchRef.current != null) {
      pendingFocusRef.current = { key: beforeSearchRef.current };
    }
    setQuery(text);
  };

  /** Bring a row to the top, by its index in `allRows`, unfolding it if need be. */
  const goToRow = (index: number) => {
    const folded = allRows.length - data.length;
    if (index >= folded) {
      // A later request replaces one still waiting for its rows.
      pendingFocusRef.current = null;
      scrollToRow(index - folded, 0, false);
      return;
    }
    pendingFocusRef.current = { key: allRows[index].key };
    setShowPrevious(true);
  };

  /** A screen reader's step: the list moves on, or back, by what is on screen. */
  const stepRows = (step: 1 | -1) => {
    if (allRows.length === 0) return;
    const shown = visibleItemsRef.current;
    const indexOf = (row: ListRow | undefined) =>
      Math.max(
        0,
        allRows.findIndex((r) => r.key === row?.key),
      );
    const last = indexOf(shown[shown.length - 1]);
    goToRow(stepRowIndex(indexOf(shown[0]), last, allRows.length, step));
  };

  /** Bring a waypoint's row into view, dropping whatever hides it. */
  const goToWaypoint = (key: string) => {
    const index = data.findIndex((row) => row.key === key);
    if (index >= 0) {
      scrollToRow(index, 0.3, true);
      return;
    }
    const row = orderedRows.find((r) => r.key === key);
    if (!row) return;
    pendingFocusRef.current = { key };
    if (!allRows.some((r) => r.key === key)) {
      setFamily('all');
      setSearchOpen(false);
      setQuery('');
    }
    if (currentKm != null && row.km < currentKm - PASSED_TOLERANCE_KM) setShowPrevious(true);
  };

  // `useGuidePaneFocus` re-reads these handlers on every render, so `apply` can
  // close over `data` directly rather than mirroring it into a ref.
  useGuidePaneFocus('list', {
    capture: () => focusFromItems(visibleItemsRef.current, totalKm, undefined, rowKm),
    apply: (focus) => {
      if (!showPrevious && passedCount > 0 && focus.startKm <= allRows[passedCount - 1].km) {
        pendingFocusRef.current = { focus };
        setShowPrevious(true);
        return;
      }
      scrollToFocus(data, focus);
    },
  });

  // What the open row says comes next, over the whole trail: the filter is what
  // the hiker is looking at, not what is out there.
  const nextLines = useMemo<NextPlaceLine[]>(() => {
    const index = orderedRows.findIndex((row) => row.key === expandedKey);
    if (index < 0) return [];
    const places = nextPlaces(
      orderedRows.map((row) => row.waypoint),
      index,
    );
    const line = (need: NextNeed, { waypoint, index: at, km }: PlaceAt<Waypoint>, suffix = '') => ({
      text:
        waypoint.name +
        (km > 0 ? `, ${shortDistance(km, units)}${suffix}` : '') +
        offTrailA11y(placeOffTrailM.get(waypoint), units) +
        recordedWaterSuffix(need, waypoint),
      key: orderedRows[at].key,
    });
    return places.flatMap(({ need, level, next, behind }) => [
      // First, as the nearer of the two.
      ...(level
        ? [{ need: `${need}-level`, label: LEVEL_NEED_LABELS[need], ...line(need, level) }]
        : []),
      ...(behind
        ? [
            {
              need: `${need}-behind`,
              label: BEHIND_NEED_LABELS[need],
              ...line(need, behind, ' back'),
            },
          ]
        : []),
      {
        need,
        label: NEXT_NEED_LABELS[need],
        ...(next ? line(need, next) : { text: 'no trail waypoint further on', key: null }),
      },
    ]);
  }, [orderedRows, expandedKey, units, placeOffTrailM]);

  // With a fix: signed distance from me. Without: the plain cumulative km.
  const fromHiker = (km: number, placeOffTrail: boolean): RowLine & { back: boolean } => {
    if (currentKm == null) {
      const plainKm = formatDistance(km, units);
      return { text: plainKm, spoken: `at ${plainKm}`, back: false };
    }
    const { label, direction: way } = formatSignedDistance(km - currentKm, units, {
      offLine: hikerOffTrail || placeOffTrail,
    });
    return { text: label, spoken: label, back: way === 'behind' };
  };

  // The rows are memoised on what they say (`WaypointRow`), so a new renderItem
  // on a GPS fix or an expand redraws only the rows whose words changed.
  const renderItem = ({ item: row }: { item: ListRow }) => {
    if (row.kind === 'poi') {
      const distance = anchorRow
        ? kmFromAnchor(row.km, { km: anchorRow.km, name: anchorRow.waypoint.name }, units)
        : fromHiker(row.km, isPlaceOffTrail(row.poi.distanceFromTrail * 1000));
      return (
        <PoiRow
          poi={row.poi}
          units={units}
          distance={distance.text}
          distanceMuted={distance.back}
          spokenDistance={distance.spoken}
          onOpen={openPoi}
        />
      );
    }
    const waypoint = row.waypoint;
    const offTrailM = placeOffTrailM.get(waypoint);
    const isAnchor = anchorRow?.key === row.key;
    const measured =
      anchorRow && !isAnchor
        ? anchorDelta(anchorRow.waypoint, waypoint, units, hasElevation)
        : null;

    const fromMe = fromHiker(row.km, isPlaceOffTrail(offTrailM));
    let distance: RowLine = fromMe;
    let muted = fromMe.back;
    const section = anchorRow ? undefined : legs?.get(row.key);
    let leg = section ? legLine(section, units) : null;
    if (isAnchor) {
      distance = { text: 'From here', spoken: 'measuring from here' };
      muted = false;
    } else if (measured) {
      distance = measured.distance;
      muted = measured.back;
      leg = measured.climb;
    }

    const shown = {
      units,
      offTrailM,
      elevation: hasElevation ? (waypoint.elevation ?? null) : null,
      favorite: favoriteSet.has(row.key),
      planned: plannedIds?.has(row.key) ?? false,
      water:
        waypoint.id && isWaterFamily(waypoint.type)
          ? (waterByWaypoint.get(waypoint.id) ?? null)
          : null,
    };
    const expanded = expandedKey === row.key;
    const hasKm = waypoint.totalDistance != null;
    return (
      <View>
        <WaypointRow
          waypoint={waypoint}
          rowKey={row.key}
          distance={distance.text}
          distanceMuted={muted}
          leg={leg?.text ?? null}
          spokenLabel={rowA11yLabel(waypoint, {
            ...shown,
            distance: distance.spoken,
            leg: leg?.spoken ?? null,
          })}
          reportedBy={reportLine(waypoint)}
          expanded={expanded}
          onOpen={openWaypoint}
          onToggle={toggleRow}
          {...shown}
        />
        {expanded && (
          <WaypointRowDetails
            name={waypoint.name}
            ownWater={ownWaterText(waypoint)}
            next={nextLines}
            measuring={isAnchor}
            onGoTo={goToWaypoint}
            onMap={guideFocus ? () => guideFocus.showOnMap(mapPointOf(waypoint)) : undefined}
            onElevation={guideFocus && hasKm ? () => guideFocus.showOnElevation(row.km) : undefined}
            onMeasure={
              hasKm ? () => setAnchorAt(isAnchor ? null : { trailId, key: row.key }) : undefined
            }
          />
        )}
      </View>
    );
  };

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
        <Pressable
          onPress={() => {
            if (searchOpen) searchFor('');
            setSearchOpen(!searchOpen);
          }}
          accessibilityRole="button"
          accessibilityLabel={searchOpen ? 'Close search' : 'Search by name'}
          accessibilityState={{ expanded: searchOpen }}
          hitSlop={spacing.sm}
          style={({ pressed }) => [styles.searchButton, pressed && styles.pressed]}
        >
          <MaterialCommunityIcons
            name={searchOpen ? 'close' : 'magnify'}
            size={glyphSizes.md}
            color={colors.accent}
          />
        </Pressable>
      </View>

      {searchOpen && (
        <View style={styles.search}>
          <PlanFilterInput
            value={query}
            onChange={searchFor}
            placeholder="Search by name"
            accessibilityLabel="Search the list by name"
            autoFocus
          />
        </View>
      )}

      <ListProfileStrip
        points={trackPoints}
        breakStarts={breakStarts}
        totalKm={totalKm}
        hasElevation={hasElevation}
        rows={allRows}
        units={units}
        currentKm={currentKm}
        anchorKm={anchorRow?.km ?? null}
        visible={visibleRange}
        onGoToRow={goToRow}
        onStep={stepRows}
      />

      {anchorRow && <MeasureBar name={anchorRow.waypoint.name} onClear={() => setAnchorAt(null)} />}

      <ScreenFlatList
        key={list.listKey}
        ref={listRef}
        {...list.listProps}
        data={list.data}
        keyExtractor={(row) => row.key}
        onViewableItemsChanged={onViewableItemsChanged}
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={jumped ? styles.contentJumped : styles.content}
        // A search result opens on the first tap, and a scroll puts the keyboard away.
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        renderItem={renderItem}
        // Variable-height rows (POI rows, chips and water status come and go),
        // so there is no fixed `getItemLayout` to give.
        ItemSeparatorComponent={RowSeparator}
        // Rows the hiker has passed are folded until this is pressed.
        ListHeaderComponent={
          passedCount > 0 && atTop ? (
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
            {searching
              ? `No places match "${query.trim()}"${activeFamily === 'all' ? '' : ` under ${chips.find((f) => f.value === activeFamily)?.label}`}.`
              : passedCount > 0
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

/**
 * The hairline between rows. Module-level so its type never changes: an inline
 * separator was a new component type every render, so every separator remounted
 * on every GPS fix.
 */
function RowSeparator() {
  const { colors } = useTheme();
  return <View style={[styles.separator, { backgroundColor: colors.border }]} />;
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
  searchButton: {
    // With the hitSlop, a full-size touch target in a chip-height row.
    minWidth: touchTarget.min - 2 * spacing.sm,
    minHeight: touchTarget.min - 2 * spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  search: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
  },
  content: {
    padding: spacing.lg,
  },
  // No padding on top: see `jumped` in `use-row-scroll`.
  contentJumped: {
    padding: spacing.lg,
    paddingTop: 0,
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
