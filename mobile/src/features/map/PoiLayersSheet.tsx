/**
 * The map's "layers" sheet: which OpenStreetMap points of interest to draw.
 *
 * A master switch plus one row per category, each with the number of markers it
 * controls, so "Camping · 13" means thirteen pins appear when it is on. The
 * counts come from `countPoisByCategory`, the same helper `visiblePois` agrees
 * with, which is what stops the sheet and the map from disagreeing.
 *
 * State is written straight to the settings store: the filter is global (not
 * per trail), persisted, and read by every POI surface through
 * `useVisiblePois`. Nothing is passed back to the caller.
 *
 * It is a plain bottom-anchored `Modal`, following ReportDialog rather than
 * reaching for a gesture-driven sheet library — a switch list does not need
 * drag-to-dismiss, and this keeps the app's one dialog pattern.
 *
 * Above the POIs, for a trail with resupply to plan, a "Resupply legs" switch
 * draws the resupply screen's carries on the map (`settings-store`
 * `showResupplyLegs`, passed in by the pane). The map numbers the legs over
 * the whole trail: the Plan screen's section is that screen's own state and
 * never reaches the map, so the note says so rather than promising the
 * planner's numbers (#287). A trail with no POIs to offer
 * opens the sheet for that switch alone (`showPoiControls` false).
 *
 * A "Background map" choice comes first: the standard map (the default), LiDAR
 * relief, vegetation cover in Australia and NZ Topo50 in New Zealand
 * (`map-style` `offeredBasemaps`; the pick is `settings-store` `nzBasemap` or
 * `basemap`, passed in by the pane as `background`). The others are drawn over
 * the internet: the note says the downloaded map shows without a signal.
 *
 * The footer is not decoration: POIs are uncurated third-party data drawn
 * beside the trail's own checked waypoints, and the walker is told so wherever
 * they are shown, with the OSM credit line.
 */

import React from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  countPoisByCategory,
  OSM_ATTRIBUTION,
  POI_CATEGORIES,
  POI_CATEGORY_LABELS,
} from '@lib/poi-display';
import type { TrailPOI, TrailPOICategory } from '@lib/trail-types';
import { Modal } from '../../navigation/Modal';
import { useTheme } from '../../theme';
import { radii, spacing, touchTarget, typography } from '../../tokens';
import { selectPoiFilter, useSettingsStore } from '../../state/settings-store';
import type { MapBasemap } from './map-style';
import { poiColor } from '../elevation/waypoint-category';
import { poiIconName } from './waypoint-icons';
import { WAYPOINT_ICON_IMAGES } from './waypoint-icon-images';

export interface PoiLayersSheetProps {
  visible: boolean;
  onClose: () => void;
  /**
   * The trail's full POI list — unfiltered, because the counts have to describe
   * what each switch would show, not what is showing now. Duplicates of curated
   * waypoints are excluded by `countPoisByCategory` itself.
   */
  pois: TrailPOI[];
  /**
   * Offered only for a guide imported on this phone (`canSearchPois`): opens
   * the on-phone OpenStreetMap search. Absent, the sheet has no search row —
   * a bundled trail's POIs come from the build.
   */
  onFindPois?: () => void;
  /**
   * The POI rows (master switch, categories, OSM footer). Default true; false
   * for a trail that has none and cannot search, opened for the legs alone.
   */
  showPoiControls?: boolean;
  /** The "Resupply legs" switch; absent when the trail has no resupply to plan. */
  resupplyLegs?: { value: boolean; onChange: (next: boolean) => void };
  /** The "Background map" choice, with the maps this guide offers. */
  background?: {
    options: readonly MapBasemap[];
    value: MapBasemap;
    onChange: (next: MapBasemap) => void;
  };
}

/** How the sheet names each background map (`background.options` says which are offered). */
export const BACKGROUND_OPTIONS: { value: MapBasemap; label: string; detail: string }[] = [
  {
    value: 'default',
    label: 'Standard map',
    detail: 'OpenStreetMap with contour lines (OpenFreeMap, or your offline map)',
  },
  {
    value: 'relief',
    label: 'LiDAR relief',
    detail:
      'Shape of the ground under the trees, 1–5 m detail where LiDAR has been flown. ' +
      'Smooth, blurry ground is 30 m satellite data. Surveys can be years old',
  },
  {
    value: 'vegetation',
    label: 'Vegetation',
    detail:
      'How much ground stays green all year: pale is bare, dark is dense. Satellite, 30 m, ' +
      'latest full year. It cannot see scrub under trees',
  },
  {
    value: 'bush',
    label: 'Bush map (LiDAR)',
    detail:
      'Darker green is thicker scrub, white is clear forest, yellow is open, grey is where the ' +
      'laser saw too little. Black lines are drops of 3 m or more. Dots, on some trails, are possible boulders. ' +
      'Covers part of the trail. Worked out by computer, not checked on the ground',
  },
  {
    value: 'nz-topo50',
    label: 'NZ Topo50',
    detail: 'Toitū Te Whenua LINZ, the 1:50,000 map New Zealand trampers carry',
  },
];

export function PoiLayersSheet({
  visible,
  onClose,
  pois,
  onFindPois,
  showPoiControls = true,
  resupplyLegs,
  background,
}: PoiLayersSheetProps) {
  const { colors } = useTheme();
  // A bottom sheet in an edge-to-edge Modal: its last row clears the navigation bar.
  const { bottom } = useSafeAreaInsets();
  const filter = useSettingsStore(selectPoiFilter);
  const setPoiEnabled = useSettingsStore((s) => s.setPoiEnabled);
  const setPoiCategory = useSettingsStore((s) => s.setPoiCategory);

  const counts = React.useMemo(() => countPoisByCategory(pois), [pois]);
  // Nothing to switch on yet (never searched, or searched and found nothing):
  // the search is the whole point of opening the sheet.
  const empty = pois.length === 0;
  // Titled for what it holds: the POI layers alone, or more than them.
  const poiOnly = showPoiControls && !resupplyLegs && !background;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      {/* Tapping the scrim dismisses, like every other sheet on the platform. */}
      <Pressable
        style={[styles.backdrop, { backgroundColor: colors.scrim }]}
        accessibilityRole="button"
        accessibilityLabel="Close map layers"
        onPress={onClose}
      >
        {/* An inner Pressable with no handler swallows taps on the sheet itself
            so toggling a switch never also dismisses the sheet. */}
        <Pressable
          style={[
            styles.sheet,
            { backgroundColor: colors.surfaceElevated, paddingBottom: spacing.xl + bottom },
          ]}
          accessibilityViewIsModal
        >
          <View style={styles.header}>
            <View style={styles.headings}>
              <Text style={[styles.title, { color: colors.textPrimary }]}>
                {poiOnly ? 'Points of interest' : 'Map layers'}
              </Text>
              {poiOnly ? (
                <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                  OpenStreetMap
                </Text>
              ) : null}
            </View>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Close map layers"
              style={({ pressed }) => [styles.done, pressed && styles.pressed]}
            >
              <Text style={[styles.doneText, { color: colors.accent }]}>Done</Text>
            </Pressable>
          </View>

          <ScrollView
            style={styles.list}
            contentContainerStyle={styles.listContent}
            bounces={false}
          >
            {background ? (
              <View
                style={[styles.backgroundBlock, { borderColor: colors.border }]}
                accessibilityRole="radiogroup"
                accessibilityLabel="Background map"
              >
                <Text style={[styles.backgroundHeading, { color: colors.textPrimary }]}>
                  Background map
                </Text>
                {BACKGROUND_OPTIONS.filter((o) => background.options.includes(o.value)).map(
                  (option) => {
                    const selected = background.value === option.value;
                    return (
                      <Pressable
                        key={option.value}
                        onPress={() => background.onChange(option.value)}
                        accessibilityRole="radio"
                        accessibilityLabel={option.label}
                        accessibilityState={{ checked: selected }}
                        style={({ pressed }) => [
                          styles.row,
                          styles.backgroundRow,
                          pressed && styles.pressed,
                        ]}
                      >
                        <View style={styles.rowText}>
                          <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
                            {option.label}
                          </Text>
                          <Text style={[styles.rowCount, { color: colors.textSecondary }]}>
                            {option.detail}
                          </Text>
                        </View>
                        <View
                          style={[
                            styles.radio,
                            { borderColor: selected ? colors.accent : colors.border },
                          ]}
                        >
                          {selected ? (
                            <View style={[styles.radioDot, { backgroundColor: colors.accent }]} />
                          ) : null}
                        </View>
                      </Pressable>
                    );
                  },
                )}
                <Text style={[styles.note, styles.legsNote, { color: colors.textSecondary }]}>
                  {background.options.includes('nz-topo50')
                    ? 'The other maps load over the internet. Without a signal the map shows your downloaded offline map instead, and NZ Topo50 only where you have downloaded it on the Offline maps screen.'
                    : 'Only the standard map works offline. Without a signal the map shows your downloaded offline map, whichever you pick here.'}
                </Text>
              </View>
            ) : null}

            {resupplyLegs ? (
              <View style={[styles.masterRow, { borderColor: colors.border }]}>
                <View style={styles.legsText}>
                  <Text style={[styles.masterLabel, { color: colors.textPrimary }]}>
                    Resupply legs
                  </Text>
                  <Text style={[styles.note, styles.legsNote, { color: colors.textSecondary }]}>
                    Each carry between your resupply stops in its own colour, numbered from the
                    start of the trail. A planner opened for one section numbers from that section.
                  </Text>
                </View>
                <Switch
                  value={resupplyLegs.value}
                  onValueChange={resupplyLegs.onChange}
                  accessibilityRole="switch"
                  accessibilityLabel="Show resupply legs"
                  accessibilityState={{ checked: resupplyLegs.value }}
                  trackColor={{ true: colors.accentMuted, false: colors.border }}
                  thumbColor={resupplyLegs.value ? colors.accent : colors.surface}
                />
              </View>
            ) : null}

            {showPoiControls ? (
              <>
                {onFindPois && empty ? (
                  <View style={styles.findBlock}>
                    <Text style={[styles.note, styles.findNote, { color: colors.textSecondary }]}>
                      This guide has no points of interest yet. Search OpenStreetMap along the route
                      to add water, campsites, shops, transport and more. You’ll see how much data
                      it uses before anything is sent.
                    </Text>
                    <FindButton onPress={onFindPois} primary />
                  </View>
                ) : null}

                <View style={[styles.masterRow, { borderColor: colors.border }]}>
                  <Text style={[styles.masterLabel, { color: colors.textPrimary }]}>
                    Show points of interest
                  </Text>
                  <Switch
                    value={filter.enabled}
                    onValueChange={setPoiEnabled}
                    accessibilityRole="switch"
                    accessibilityLabel="Show points of interest"
                    accessibilityState={{ checked: filter.enabled }}
                    trackColor={{ true: colors.accentMuted, false: colors.border }}
                    thumbColor={filter.enabled ? colors.accent : colors.surface}
                  />
                </View>

                {POI_CATEGORIES.map((category) => (
                  <CategoryRow
                    key={category}
                    category={category}
                    count={counts[category]}
                    // A category with nothing to show is inert rather than hidden:
                    // "Emergency · 0" is the answer to "why do I see none?".
                    enabled={filter.enabled}
                    visible={filter.categories[category]}
                    onChange={(next) => setPoiCategory(category, next)}
                  />
                ))}

                <Text style={[styles.note, { color: colors.textSecondary }]}>
                  Uncurated OpenStreetMap data, shown alongside the trail’s own waypoints so you can
                  judge it.
                </Text>
                <Text style={[styles.attribution, { color: colors.textSecondary }]}>
                  {OSM_ATTRIBUTION}
                </Text>
                {onFindPois && !empty ? <FindButton onPress={onFindPois} /> : null}
              </>
            ) : null}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** "Find places along this route": into the on-phone search screen. */
function FindButton({ onPress, primary = false }: { onPress: () => void; primary?: boolean }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Find places along this route (OpenStreetMap)"
      style={({ pressed }) => [
        styles.findButton,
        primary
          ? { backgroundColor: colors.accent, borderColor: colors.accent }
          : { borderColor: colors.border },
        pressed && styles.pressed,
      ]}
    >
      <Text style={[styles.findLabel, { color: primary ? colors.accentText : colors.accent }]}>
        {primary ? 'Find places along this route' : 'Search OpenStreetMap again'}
      </Text>
      <Text style={[styles.findSub, { color: primary ? colors.accentText : colors.textSecondary }]}>
        OpenStreetMap
      </Text>
    </Pressable>
  );
}

function CategoryRow({
  category,
  count,
  enabled,
  visible,
  onChange,
}: {
  category: TrailPOICategory;
  count: number;
  /** The master switch. Off greys every category row out. */
  enabled: boolean;
  visible: boolean;
  onChange: (next: boolean) => void;
}) {
  const { colors } = useTheme();
  const label = POI_CATEGORY_LABELS[category];
  const disabled = !enabled || count === 0;
  const tint = poiColor(category, colors);

  return (
    <View style={[styles.row, disabled && styles.rowDisabled]}>
      {/* The map's badge, shrunk: the same glyph inside a ring in the category
          colour, so a row is recognisable as the marker it controls. The glyph
          PNGs are dark ink, so they are tinted to the theme's text colour
          rather than left to vanish against a dark sheet. */}
      <View style={[styles.badge, { borderColor: tint, backgroundColor: colors.surface }]}>
        <Image
          source={WAYPOINT_ICON_IMAGES[poiIconName(category)]}
          style={[styles.glyph, { tintColor: colors.textPrimary }]}
          accessibilityIgnoresInvertColors
        />
      </View>
      <View style={styles.rowText}>
        <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>{label}</Text>
        <Text style={[styles.rowCount, { color: colors.textSecondary }]}>
          {count === 1 ? '1 point' : `${count} points`}
        </Text>
      </View>
      <Switch
        value={visible && !disabled}
        onValueChange={onChange}
        disabled={disabled}
        accessibilityRole="switch"
        accessibilityLabel={`${label} points of interest`}
        accessibilityHint={count === 0 ? 'None on this trail' : undefined}
        accessibilityState={{ checked: visible && !disabled, disabled }}
        trackColor={{ true: colors.accentMuted, false: colors.border }}
        thumbColor={visible && !disabled ? colors.accent : colors.surface}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xl,
    maxHeight: '85%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    gap: spacing.md,
  },
  headings: {
    flex: 1,
    gap: spacing.xs,
  },
  title: {
    ...typography.titleLarge,
  },
  subtitle: {
    ...typography.caption,
  },
  done: {
    minHeight: touchTarget.min,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  doneText: {
    ...typography.titleSmall,
  },
  list: {
    flexGrow: 0,
  },
  listContent: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    gap: spacing.xs,
  },
  masterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    minHeight: touchTarget.min,
    paddingBottom: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  masterLabel: {
    ...typography.body,
    flex: 1,
    fontWeight: '600',
  },
  legsText: {
    flex: 1,
  },
  backgroundHeading: {
    ...typography.body,
    fontWeight: '600',
    marginBottom: spacing.sm,
  },
  backgroundRow: {
    paddingVertical: spacing.sm,
  },
  backgroundBlock: {
    paddingBottom: spacing.sm,
    marginBottom: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  radio: {
    width: 22,
    height: 22,
    borderRadius: radii.full,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioDot: {
    width: 10,
    height: 10,
    borderRadius: radii.full,
  },
  legsNote: {
    marginTop: spacing.xs,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: touchTarget.min,
  },
  rowDisabled: {
    opacity: 0.4,
  },
  badge: {
    width: 28,
    height: 28,
    borderRadius: radii.full,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  glyph: {
    width: 16,
    height: 16,
    resizeMode: 'contain',
  },
  rowText: {
    flex: 1,
  },
  rowLabel: {
    ...typography.body,
  },
  rowCount: {
    ...typography.caption,
  },
  note: {
    ...typography.caption,
    marginTop: spacing.md,
  },
  attribution: {
    ...typography.caption,
  },
  pressed: {
    opacity: 0.6,
  },
  findBlock: {
    gap: spacing.sm,
    paddingBottom: spacing.md,
  },
  findNote: {
    marginTop: 0,
  },
  findButton: {
    minHeight: touchTarget.min,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    marginTop: spacing.sm,
  },
  findLabel: {
    ...typography.titleSmall,
  },
  findSub: {
    ...typography.caption,
  },
});
