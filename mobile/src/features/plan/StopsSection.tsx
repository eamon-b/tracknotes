/**
 * The Stops list — the heart of the planner. You walk down the places you
 * could sleep and tap one to make it tonight's stop; the day cards above
 * re-split as you go. Nothing here generates anything.
 *
 * Rows default to the overnight candidates (`plan-stops.stopCandidates`),
 * because a trail's full waypoint list is mostly water and junctions; the "All
 * waypoints" switch opens it up for the hiker who wants to finish at a
 * trailhead or a river crossing.
 *
 * Each row carries a services strip read from the trail's OSM POIs
 * (`@lib/plan-editor` `servicesAtStop`, 1 km either side). A greyed glyph means
 * "OSM knows of nothing like that here"; a trail with no POI data at all
 * (`pois === undefined` — CDT, Te Araroa) hides the strips entirely and says so
 * once in the footer, because "no services" and "we cannot answer" are not the
 * same claim to make about a water source.
 *
 * Where the trail has an alternate, a card sits where it branches off the
 * line walked, saying what it is against the main route it replaces, with the
 * one control: take it, or stay on the main route. Taking it lists its own
 * places after the card, with their distances along it, and a second card
 * where it rejoins (`@lib/plan-alternates` `alternateMarkers`).
 *
 * The filter box above the rows narrows them by name (`@lib/name-filter`,
 * case- and accent-insensitive, as on the web). It is a view only: ticks stay
 * as they are, and the branch/rejoin cards step aside while it is in use,
 * since they are not places the hiker searched for.
 *
 * Presentational: every edit goes back out through the callbacks, which the
 * screen turns into `plans-store.apply` calls.
 */

import React, { useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View, type HostInstance } from 'react-native';
import { formatDistance, formatElevation } from '@lib/format-distance';
import { findStop, servicesAtStop, type StopServices } from '@lib/plan-editor';
import { OSM_ATTRIBUTION } from '@lib/poi-display';
import { filterByName, nameQuery } from '@lib/name-filter';
import { KM_EPSILON } from '@lib/plan-direction';
import type { AlternateMarker } from '@lib/plan-alternates';
import type { PlanDocument, PlanStop } from '@lib/plan-types';
import type { TrailPOI } from '@lib/trail-types';
import { useTheme } from '../../theme';
import { radii, spacing, typography } from '../../tokens';
import type { Units } from '../../state/settings-store';
import { spokenClimb } from './plan-format';
import { StopEditor } from './StopEditor';
import { OffTrailBadge, offTrailA11y } from '../guide/OffTrailBadge';
import type { MapPoint } from '../guide/GuideFocusContext';
import { ShowOnMapIconButton } from '../guide/ShowOnMap';
import { PlanFilterInput } from './PlanFilterInput';
import { stopKeyOf, type StopCandidate, type StopLeg } from './plan-stops';

/** Rows revealed at a time — a long trail's "All waypoints" list is thousands. */
const PAGE_SIZE = 50;

/** The services strip, in the order the web page shows them. */
const SERVICE_GLYPHS: { key: keyof StopServices; glyph: string; label: string }[] = [
  { key: 'camping', glyph: '⛺', label: 'Camping' },
  { key: 'lodging', glyph: '🛏', label: 'Beds' },
  { key: 'shop', glyph: '🛒', label: 'Shop' },
  { key: 'food', glyph: '🍽', label: 'Food' },
  { key: 'water', glyph: '💧', label: 'Water' },
  { key: 'transport', glyph: '🚌', label: 'Transport' },
];

export interface StopsSectionProps {
  candidates: StopCandidate[];
  /** The trail's plan, or undefined when it has none yet (nothing is ticked). */
  plan: PlanDocument | undefined;
  /** The guide trail's POIs — `undefined` for a trail never enriched. */
  pois: TrailPOI[] | undefined;
  units: Units;
  /**
   * Each row's walk from the stop before it (`plan-stops.stopLegs`), keyed by
   * candidate key. The row shows this — the day so far — rather than its km
   * along the whole trail, because the list is for cutting the trail into days.
   */
  legs: Map<string, StopLeg>;
  /** False for a trail with no usable profile: the climb figures would be zeros. */
  showClimb: boolean;
  /**
   * How far each place is from the trail line, by waypoint id
   * (`placeOffTrailMeters(trail).byId`): a town 3 km down a side road is a
   * stop with a walk in and out, and its row says so.
   */
  offTrailM?: ReadonlyMap<string, number | null>;
  showAll: boolean;
  onShowAll: (showAll: boolean) => void;
  onToggle: (candidate: StopCandidate) => void;
  onNights: (candidate: StopCandidate, nights: number) => void;
  onNote: (candidate: StopCandidate, note: string) => void;
  onBooked: (candidate: StopCandidate, booked: boolean) => void;
  /**
   * The hiker's km (active), or null with no on-trail fix. A "You are here"
   * divider is drawn before the first place at or past it, and the rows up to
   * it are revealed however far down the trail it is.
   */
  currentKm?: number | null;
  /** Called with the divider once it is laid out, so the screen can scroll to it. */
  onHereLayout?: (marker: HostInstance) => void;
  /** Branch and rejoin cards, in active km (`alternateMarkers`). */
  alternates?: AlternateMarker[];
  /** Take an alternate (`true`) or go back to the main route. */
  onAlternate?: (name: string, take: boolean) => void;
  /** Show a place on the guide's map (its `point`); no button without it. */
  onShowOnMap?: (point: MapPoint) => void;
}

/**
 * Where each card goes among the candidates: a branch after the places at its
 * km, a rejoin before them. Keyed by the index of the row it precedes
 * (`candidates.length` for after the last).
 */
export function alternateCardSlots(
  candidates: readonly Pick<StopCandidate, 'activeKm'>[],
  markers: readonly AlternateMarker[],
): Map<number, AlternateMarker[]> {
  const slots = new Map<number, AlternateMarker[]>();
  for (const marker of markers) {
    const index =
      marker.kind === 'branch'
        ? candidates.findIndex((c) => c.activeKm > marker.activeKm + KM_EPSILON / 2)
        : candidates.findIndex((c) => c.activeKm >= marker.activeKm - KM_EPSILON / 2);
    const at = index === -1 ? candidates.length : index;
    slots.set(at, [...(slots.get(at) ?? []), marker]);
  }
  return slots;
}

export function StopsSection(props: StopsSectionProps) {
  const { colors } = useTheme();
  const { plan, pois, units, showAll } = props;
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [filter, setFilter] = useState('');
  const filtering = nameQuery(filter) !== '';
  const allCandidates = props.candidates;
  const candidates = useMemo(
    () => filterByName(allCandidates, filter, (c) => c.name),
    [allCandidates, filter],
  );

  // One pass over the POIs per candidate is O(rows × pois); memoised on the
  // list so a tap (which changes only the plan) never re-scans them.
  const services = useMemo(() => {
    const map = new Map<string, StopServices | undefined>();
    for (const candidate of allCandidates) {
      map.set(candidate.key, servicesAtStop({ km: candidate.activeKm }, pois));
    }
    return map;
  }, [allCandidates, pois]);

  const currentKm = props.currentKm ?? null;
  const hereIndex = useMemo(() => {
    if (currentKm === null) return -1;
    const idx = candidates.findIndex((c) => c.activeKm >= currentKm);
    return idx === -1 ? candidates.length : idx;
  }, [candidates, currentKm]);
  const markerRef = useRef<HostInstance>(null);

  // The divider is always inside the revealed rows, with a few places after it.
  const shown = Math.max(visibleCount, hereIndex + 10);
  const visible = candidates.slice(0, shown);
  const remaining = candidates.length - visible.length;

  const slots = useMemo(
    () => alternateCardSlots(candidates, filtering ? [] : (props.alternates ?? [])),
    [candidates, filtering, props.alternates],
  );
  const cardsAt = (index: number) =>
    (slots.get(index) ?? []).map((marker) => (
      <AlternateCard
        key={`${marker.kind}:${marker.alternate.name}`}
        marker={marker}
        units={units}
        showClimb={props.showClimb}
        onAlternate={props.onAlternate}
      />
    ));

  return (
    <View style={styles.root}>
      <View style={styles.headRow}>
        <Text style={[styles.headLabel, { color: colors.textSecondary }]}>All waypoints</Text>
        <Switch
          value={showAll}
          onValueChange={props.onShowAll}
          accessibilityLabel="Show all waypoints"
          accessibilityRole="switch"
        />
      </View>

      {allCandidates.length > 0 && (
        <PlanFilterInput
          value={filter}
          onChange={setFilter}
          placeholder="Filter places…"
          accessibilityLabel="Filter places by name"
        />
      )}

      {candidates.length === 0 ? (
        <Text style={[styles.empty, { color: colors.textSecondary }]}>
          {allCandidates.length === 0
            ? 'This trail has no places listed to stop at.'
            : 'No places match.'}
        </Text>
      ) : (
        visible.map((candidate, i) => (
          <React.Fragment key={candidate.key}>
            {cardsAt(i)}
            {i === hereIndex && (
              <HereMarker
                ref={markerRef}
                onLayout={() => markerRef.current && props.onHereLayout?.(markerRef.current)}
              />
            )}
            <StopRow
              candidate={candidate}
              stop={plan ? findStop(plan, stopKeyOf(candidate)) : undefined}
              services={services.get(candidate.key)}
              leg={props.legs.get(candidate.key)}
              offTrailM={
                candidate.waypointId ? props.offTrailM?.get(candidate.waypointId) : undefined
              }
              showClimb={props.showClimb}
              units={units}
              onToggle={props.onToggle}
              onNights={props.onNights}
              onNote={props.onNote}
              onBooked={props.onBooked}
              onShowOnMap={candidate.point ? props.onShowOnMap : undefined}
            />
          </React.Fragment>
        ))
      )}
      {remaining === 0 && cardsAt(candidates.length)}
      {candidates.length > 0 && hereIndex === candidates.length && (
        <HereMarker
          ref={markerRef}
          onLayout={() => markerRef.current && props.onHereLayout?.(markerRef.current)}
        />
      )}

      {remaining > 0 && (
        <Pressable
          onPress={() => setVisibleCount(shown + PAGE_SIZE)}
          accessibilityRole="button"
          accessibilityLabel={`Show more places, ${remaining} remaining`}
          hitSlop={spacing.xs}
        >
          <Text style={[styles.more, { color: colors.accent }]}>
            {`Show more (${remaining} remaining)`}
          </Text>
        </Pressable>
      )}

      <Text style={[styles.footer, { color: colors.textSecondary }]}>
        {pois === undefined
          ? 'No OSM data for this trail — services are unknown, not absent.'
          : `Services from OpenStreetMap, within 1 km. ${OSM_ATTRIBUTION}`}
      </Text>
    </View>
  );
}

/** The "You are here" divider between the places behind and ahead of the hiker. */
const HereMarker = React.forwardRef<HostInstance, { onLayout: () => void }>(function HereMarker(
  { onLayout },
  ref,
) {
  const { colors } = useTheme();
  return (
    <View ref={ref} onLayout={onLayout} style={styles.here} accessibilityLabel="You are here">
      <View style={[styles.hereRule, { backgroundColor: colors.accent }]} />
      <Text style={[styles.hereLabel, { color: colors.accent }]}>You are here</Text>
      <View style={[styles.hereRule, { backgroundColor: colors.accent }]} />
    </View>
  );
});

/** Where an alternate leaves the line walked, or comes back to it. */
const AlternateCard = React.memo(function AlternateCard({
  marker,
  units,
  showClimb,
  onAlternate,
}: {
  marker: AlternateMarker;
  units: Units;
  showClimb: boolean;
  onAlternate?: (name: string, take: boolean) => void;
}) {
  const { colors } = useTheme();
  const { alternate, taken, kind } = marker;
  const borderColor = taken || kind === 'rejoin' ? colors.accent : colors.border;
  if (kind === 'rejoin') {
    return (
      <View
        style={[styles.altCard, { backgroundColor: colors.surfaceElevated, borderColor }]}
        accessibilityLabel={`${alternate.name} rejoins the main route`}
      >
        <Text style={[styles.altTitle, { color: colors.textPrimary }]}>
          {`↩ ${alternate.name} rejoins the main route`}
        </Text>
      </View>
    );
  }
  const delta = alternate.distanceKm - alternate.mainDistanceKm;
  const deltaText =
    Math.abs(delta) < 0.05
      ? 'same distance as the main route'
      : `${formatDistance(Math.abs(delta), units)} ${delta > 0 ? 'longer' : 'shorter'} than the main route`;
  const climb = showClimb
    ? ` · ↑ ${formatElevation(alternate.ascentM, units)} · ↓ ${formatElevation(alternate.descentM, units)}`
    : '';
  const action = taken ? 'Stay on the main route' : 'Take this alternate';
  return (
    <View
      style={[
        styles.altCard,
        taken ? styles.altTaken : styles.altOffered,
        { backgroundColor: colors.surfaceElevated, borderColor },
      ]}
    >
      <Text style={[styles.altTitle, { color: colors.textPrimary }]}>
        {taken ? `⑂ Taking ${alternate.name}` : `⑂ ${alternate.name} branches off here`}
      </Text>
      <Text style={[styles.km, { color: colors.textSecondary }]}>
        {`${formatDistance(alternate.distanceKm, units)}${climb} · ${deltaText}`}
      </Text>
      {onAlternate && (
        <Pressable
          onPress={() => onAlternate(alternate.name, !taken)}
          accessibilityRole="button"
          accessibilityLabel={`${action}: ${alternate.name}`}
          hitSlop={spacing.xs}
          style={({ pressed }) => pressed && styles.pressed}
        >
          <Text style={[styles.altAction, { color: colors.accent }]}>{action}</Text>
        </Pressable>
      )}
    </View>
  );
});

/**
 * One place. Memoised, and handed the screen's callbacks unbound (each takes
 * the candidate), so a GPS fix that re-renders the list for its "You are here"
 * divider re-renders no row whose place, stop and leg are unchanged — the
 * screen keeps the callbacks stable for the same reason.
 */
const StopRow = React.memo(function StopRow({
  candidate,
  stop,
  services,
  leg,
  offTrailM,
  showClimb,
  units,
  onToggle,
  onNights,
  onNote,
  onBooked,
  onShowOnMap,
}: {
  candidate: StopCandidate;
  stop: PlanStop | undefined;
  services: StopServices | undefined;
  leg: StopLeg | undefined;
  offTrailM: number | null | undefined;
  showClimb: boolean;
  units: Units;
  onToggle: (candidate: StopCandidate) => void;
  onNights: (candidate: StopCandidate, nights: number) => void;
  onNote: (candidate: StopCandidate, note: string) => void;
  onBooked: (candidate: StopCandidate, booked: boolean) => void;
  /** Absent for a place with no point, or when the screen has no map to show. */
  onShowOnMap?: (point: MapPoint) => void;
}) {
  const { colors } = useTheme();
  const checked = stop !== undefined;
  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.surface,
          borderColor: checked ? colors.accent : colors.border,
        },
      ]}
    >
      <View style={styles.rowLine}>
        <Pressable
          onPress={() => onToggle(candidate)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked }}
          accessibilityLabel={`${candidate.name}${offTrailA11y(offTrailM, units)}`}
          accessibilityHint={rowFacts(leg, services, units, showClimb)}
          style={({ pressed }) => [styles.rowPress, pressed && styles.pressed]}
        >
          <View
            style={[
              styles.tick,
              {
                borderColor: checked ? colors.accent : colors.border,
                backgroundColor: checked ? colors.accent : 'transparent',
              },
            ]}
          >
            {checked && <Text style={[styles.tickGlyph, { color: colors.accentText }]}>✓</Text>}
          </View>
          <View style={styles.rowBody}>
            <Text style={[styles.name, { color: colors.textPrimary }]} numberOfLines={1}>
              {candidate.name}
            </Text>
            <Text style={[styles.km, { color: colors.textSecondary }]}>
              {leg ? legText(leg, units, showClimb) : formatDistance(candidate.activeKm, units)}
            </Text>
            <OffTrailBadge metres={offTrailM} units={units} style={styles.offTrail} />
            {services && <ServicesStrip services={services} />}
          </View>
        </Pressable>
        {/* Beside the checkbox, not in it: an accessible parent would hide it
            from a screen reader. */}
        {onShowOnMap && candidate.point && (
          <ShowOnMapIconButton
            name={candidate.name}
            onPress={() => onShowOnMap(candidate.point!)}
          />
        )}
      </View>

      {stop && (
        <View style={[styles.editor, { borderTopColor: colors.border }]}>
          <StopEditor
            stop={stop}
            onNights={(nights) => onNights(candidate, nights)}
            onNote={(note) => onNote(candidate, note)}
            onBooked={(booked) => onBooked(candidate, booked)}
          />
        </View>
      )}
    </View>
  );
});

/** "12.4 km · ↑ 540 m · ↓ 320 m" — the day so far, from the previous stop. */
function legText(leg: StopLeg, units: Units, showClimb: boolean): string {
  const offRoute = leg.offTrailKm ? ` (${formatDistance(leg.offTrailKm, units)} off route)` : '';
  const distance = `${formatDistance(leg.distanceKm, units)}${offRoute}`;
  if (!showClimb) return distance;
  return `${distance} · ↑ ${formatElevation(leg.ascentM, units)} · ↓ ${formatElevation(leg.descentM, units)}`;
}

/**
 * The row's figures and services as its hint: the row is one accessible element
 * whose label replaces its children's, so it must say them (as the resupply
 * screen's radios do). Undefined for a row with neither.
 */
function rowFacts(
  leg: StopLeg | undefined,
  services: StopServices | undefined,
  units: Units,
  showClimb: boolean,
): string | undefined {
  const walk = leg
    ? `Leg of ${formatDistance(leg.distanceKm, units)}${showClimb ? `, ${spokenClimb(leg.ascentM, leg.descentM, units)}` : ''}`
    : '';
  const known = services
    ? SERVICE_GLYPHS.filter(({ key }) => services[key] === true)
        .map(({ label }) => label)
        .join(', ')
    : '';
  const nearby = known === '' ? '' : `Nearby: ${known}`;
  return [walk, nearby].filter((part) => part !== '').join('. ') || undefined;
}

/** ⛺ 🛏 🛒 🍽 💧 🚌 — lit for what OSM knows is here, greyed for what it does not. */
function ServicesStrip({ services }: { services: StopServices }) {
  const { colors } = useTheme();
  return (
    <View style={styles.services}>
      {SERVICE_GLYPHS.map(({ key, glyph, label }) => {
        const present = services[key] === true;
        return (
          <Text
            key={key}
            accessibilityLabel={present ? label : `No ${label.toLowerCase()}`}
            style={[
              styles.serviceGlyph,
              !present && styles.serviceAbsent,
              { color: colors.textPrimary },
            ]}
          >
            {glyph}
          </Text>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: spacing.sm },
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headLabel: { ...typography.bodySmall },
  empty: { ...typography.bodySmall, paddingVertical: spacing.md },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
  },
  rowLine: { flexDirection: 'row', alignItems: 'center', paddingRight: spacing.xs },
  rowPress: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
  },
  rowBody: { flex: 1, gap: 2 },
  name: { ...typography.bodySmall, fontWeight: '600' },
  km: { ...typography.caption, fontVariant: ['tabular-nums'] },
  offTrail: { alignSelf: 'flex-start', marginTop: spacing.xs },
  services: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
  serviceGlyph: { ...typography.caption },
  serviceAbsent: { opacity: 0.25 },
  tick: {
    width: 24,
    height: 24,
    borderRadius: radii.sm,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tickGlyph: { fontWeight: '700' },
  editor: {
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: spacing.md,
  },
  here: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  hereRule: { flex: 1, height: 2 },
  hereLabel: { ...typography.caption, fontWeight: '700' },
  more: { ...typography.bodySmall, fontWeight: '700', paddingVertical: spacing.xs },
  altCard: {
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.xs,
  },
  altOffered: { borderStyle: 'dashed' },
  altTaken: { borderStyle: 'solid' },
  altTitle: { ...typography.bodySmall, fontWeight: '700' },
  altAction: { ...typography.bodySmall, fontWeight: '700', paddingTop: spacing.xs },
  footer: { ...typography.caption },
  pressed: { opacity: 0.6 },
});
