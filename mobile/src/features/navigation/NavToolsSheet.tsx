/**
 * The map's navigation sheet: where you are (every format), go to a place,
 * measure between two points, take a bearing on a landmark, and the hiker's
 * navigation inputs (when a fix counts as old or vague, the off-route buzz).
 *
 * A plain bottom-anchored `Modal`, the app's one sheet pattern (see
 * `PoiLayersSheet`). The position shown is the one when the sheet opened, so
 * the figures (and a what3words lookup) hold still while being read out;
 * "Update" takes the latest fix.
 */

import React, { useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { formatDistance, type DistanceUnit } from '@lib/format-distance';
import { filterByName } from '@lib/name-filter';
import { poiCategoryLabel, poiDisplayName } from '@lib/poi-display';
import { waypointTypeLabel } from '@lib/waypoint-taxonomy';
import type { TrailPOI } from '@lib/trail-types';
import { useTheme } from '../../theme';
import { glyphSizes, radii, spacing, touchTarget, typography } from '../../tokens';
import type { TrailJsonWaypoint } from '../../services/trail-assets';
import { formatShortDistance } from '../guide/waypoint-filters';
import { LocationReadout } from './LocationReadout';
import {
  DEFAULT_OFF_ROUTE_ALERT_M,
  useBreadcrumbSettingsStore,
} from '../../state/breadcrumb-settings-store';
import { requestOffRouteAlertPermission } from '../breadcrumb/off-route-alert';
import {
  clampNavPref,
  NAV_PREF_LIMITS,
  useNavPrefsStore,
  type NavNumberPref,
} from './nav-prefs-store';
import type { NavTarget } from './use-map-navigation';

/** One row of the "Go to" picker: a waypoint or a point of interest. */
export interface GoToOption extends NavTarget {
  key: string;
  /** "Hut · km 123.4" */
  detail: string;
}

/** How many matches the picker lists at once (type to narrow it down). */
const MAX_OPTIONS = 60;

/** The trail's waypoints and (visible) POIs as picker rows, in trail order. */
export function goToOptions(
  waypoints: readonly TrailJsonWaypoint[],
  pois: readonly TrailPOI[],
  units: DistanceUnit,
): GoToOption[] {
  const out: (GoToOption & { km: number })[] = [];
  waypoints.forEach((wp, i) => {
    const km = wp.totalDistance ?? 0;
    out.push({
      key: `wp-${wp.id ?? i}`,
      name: wp.name,
      lat: wp.lat,
      lon: wp.lon,
      elevation: typeof wp.elevation === 'number' ? wp.elevation : null,
      detail: `${waypointTypeLabel(wp.type)} · ${formatDistance(km, units)}`,
      km,
    });
  });
  for (const poi of pois) {
    out.push({
      key: `poi-${poi.type}-${poi.id}`,
      name: poiDisplayName(poi),
      lat: poi.lat,
      lon: poi.lon,
      // OSM points of interest carry no height here.
      elevation: null,
      detail: `${poiCategoryLabel(poi.category)} (OpenStreetMap) · ${formatDistance(poi.distanceAlongTrail, units)}`,
      km: poi.distanceAlongTrail,
    });
  }
  return out.sort((a, b) => a.km - b.km).map(({ km: _km, ...rest }) => rest);
}

export interface NavToolsSheetProps {
  visible: boolean;
  onClose: () => void;
  position: { lat: number; lon: number } | null;
  units: DistanceUnit;
  waypoints: readonly TrailJsonWaypoint[];
  pois: readonly TrailPOI[];
  onGoTo: (target: NavTarget) => void;
  onMeasure: () => void;
  onLandmark: () => void;
}

type View_ = 'menu' | 'goto';

export function NavToolsSheet({
  visible,
  onClose,
  position,
  units,
  waypoints,
  pois,
  onGoTo,
  onMeasure,
  onLandmark,
}: NavToolsSheetProps) {
  const { colors } = useTheme();
  const { bottom } = useSafeAreaInsets();
  const [view, setView] = useState<View_>('menu');
  const [query, setQuery] = useState('');
  // The position as it was when the sheet opened (see the header): reset on
  // each opening, while rendering it ("adjust state on a prop change").
  const [shown, setShown] = useState(position);
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setShown(position);
      setView('menu');
      setQuery('');
    }
  }

  const options = useMemo(
    () => (view === 'goto' ? goToOptions(waypoints, pois, units) : []),
    [view, waypoints, pois, units],
  );
  const matches = useMemo(
    () => filterByName(options, query, (o) => o.name).slice(0, MAX_OPTIONS),
    [options, query],
  );

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable
        style={[styles.backdrop, { backgroundColor: colors.scrim }]}
        accessibilityRole="button"
        accessibilityLabel="Close navigation tools"
        onPress={onClose}
      >
        <Pressable
          style={[
            styles.sheet,
            { backgroundColor: colors.surfaceElevated, paddingBottom: spacing.xl + bottom },
          ]}
          accessibilityViewIsModal
        >
          <View style={styles.header}>
            <Text style={[styles.title, { color: colors.textPrimary }]}>
              {view === 'goto' ? 'Go to a place' : 'Navigation'}
            </Text>
            <Pressable
              onPress={view === 'goto' ? () => setView('menu') : onClose}
              accessibilityRole="button"
              accessibilityLabel={
                view === 'goto' ? 'Back to navigation tools' : 'Close navigation tools'
              }
              style={({ pressed }) => [styles.done, pressed && styles.pressed]}
            >
              <Text style={[styles.doneText, { color: colors.accent }]}>
                {view === 'goto' ? 'Back' : 'Done'}
              </Text>
            </Pressable>
          </View>

          {view === 'goto' ? (
            <>
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="Search waypoints and places"
                placeholderTextColor={colors.textSecondary}
                accessibilityLabel="Search waypoints and places"
                autoCorrect={false}
                style={[
                  styles.search,
                  {
                    color: colors.textPrimary,
                    borderColor: colors.border,
                    backgroundColor: colors.surface,
                  },
                ]}
              />
              <ScrollView
                style={styles.list}
                contentContainerStyle={styles.listContent}
                keyboardShouldPersistTaps="handled"
              >
                {matches.map((o) => (
                  <Pressable
                    key={o.key}
                    onPress={() => {
                      onGoTo({ name: o.name, lat: o.lat, lon: o.lon, elevation: o.elevation });
                      onClose();
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`Go to ${o.name}, ${o.detail}`}
                    style={({ pressed }) => [
                      styles.option,
                      { borderColor: colors.border },
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text
                      style={[styles.optionName, { color: colors.textPrimary }]}
                      numberOfLines={1}
                    >
                      {o.name}
                    </Text>
                    <Text style={[styles.note, { color: colors.textSecondary }]} numberOfLines={1}>
                      {o.detail}
                    </Text>
                  </Pressable>
                ))}
                {matches.length === 0 ? (
                  <Text style={[styles.note, { color: colors.textSecondary }]}>
                    Nothing by that name.
                  </Text>
                ) : null}
              </ScrollView>
            </>
          ) : (
            <ScrollView
              style={styles.list}
              contentContainerStyle={styles.listContent}
              bounces={false}
            >
              <View style={styles.sectionHeader}>
                <Text style={[styles.section, { color: colors.textSecondary }]}>Your position</Text>
                {shown && position && (shown.lat !== position.lat || shown.lon !== position.lon) ? (
                  <Pressable
                    onPress={() => setShown(position)}
                    accessibilityRole="button"
                    accessibilityLabel="Update to your latest position"
                    style={({ pressed }) => [styles.done, pressed && styles.pressed]}
                  >
                    <Text style={[styles.doneText, { color: colors.accent }]}>Update</Text>
                  </Pressable>
                ) : null}
              </View>
              {shown ? (
                <LocationReadout lat={shown.lat} lon={shown.lon} />
              ) : (
                <Text style={[styles.note, { color: colors.textSecondary }]}>
                  Turn on your location (the ⦿ button on the map) to see where you are.
                </Text>
              )}

              <Text style={[styles.section, { color: colors.textSecondary }]}>Tools</Text>
              <ToolRow
                icon="map-marker-distance"
                label="Go to a place"
                detail="Straight-line bearing, distance and climb to a waypoint or point of interest"
                onPress={() => setView('goto')}
              />
              <ToolRow
                icon="ruler"
                label="Measure between two points"
                detail="Tap two points on the map for the distance and bearing between them"
                onPress={() => {
                  onMeasure();
                  onClose();
                }}
              />
              <ToolRow
                icon="compass-outline"
                label="Take a bearing on a landmark"
                detail="Point the phone at something to read and lock its compass bearing"
                onPress={() => {
                  onLandmark();
                  onClose();
                }}
              />

              <Text style={[styles.section, { color: colors.textSecondary }]}>Your settings</Text>
              <NavSettingsSection units={units} />
            </ScrollView>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function ToolRow({
  icon,
  label,
  detail,
  onPress,
}: {
  icon: 'map-marker-distance' | 'ruler' | 'compass-outline';
  label: string;
  detail: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={detail}
      style={({ pressed }) => [styles.toolRow, pressed && styles.pressed]}
    >
      <MaterialCommunityIcons name={icon} size={glyphSizes.lg} color={colors.accent} />
      <View style={styles.flex}>
        <Text style={[styles.optionName, { color: colors.textPrimary }]}>{label}</Text>
        <Text style={[styles.note, { color: colors.textSecondary }]}>{detail}</Text>
      </View>
    </Pressable>
  );
}

/**
 * The hiker's navigation inputs, each showing its current figure (the default
 * until changed) with − / + steps.
 */
export function NavSettingsSection({ units }: { units: DistanceUnit }) {
  const { colors } = useTheme();
  const prefs = useNavPrefsStore();
  const metres = (m: number) => formatShortDistance(m, units);
  return (
    <View style={styles.settings}>
      <PrefStepper
        prefKey="staleFixMinutes"
        label="Warn when the fix is older than"
        value={`${prefs.staleFixMinutes} min`}
      />
      <PrefStepper
        prefKey="vagueFixMeters"
        label="Warn when the fix is vaguer than"
        value={`±${metres(prefs.vagueFixMeters)}`}
      />
      <OffRouteAlertRow />
    </View>
  );
}

/**
 * The off-route alert's switch. It is the same setting as Settings → Breadcrumb
 * tracks (one alert, `off-route-alert.ts`): off until turned on, at
 * DEFAULT_OFF_ROUTE_ALERT_M to start with, the distance changed there.
 */
function OffRouteAlertRow() {
  const { colors } = useTheme();
  const alertM = useBreadcrumbSettingsStore((s) => s.offRouteAlertM);
  const setAlertM = useBreadcrumbSettingsStore((s) => s.setOffRouteAlertM);
  const on = alertM != null;
  const onChange = (next: boolean) => {
    if (!next) {
      setAlertM(null);
      return;
    }
    setAlertM(DEFAULT_OFF_ROUTE_ALERT_M);
    void requestOffRouteAlertPermission();
  };
  return (
    <>
      <View style={styles.settingRow}>
        <Text style={[styles.flex, styles.settingLabel, { color: colors.textPrimary }]}>
          Alert when off the trail
        </Text>
        <Switch
          value={on}
          onValueChange={onChange}
          accessibilityRole="switch"
          accessibilityLabel="Alert when off the trail"
          accessibilityState={{ checked: on }}
          trackColor={{ true: colors.accentMuted, false: colors.border }}
          thumbColor={on ? colors.accent : colors.surface}
        />
      </View>
      <Text style={[styles.note, { color: colors.textSecondary }]}>
        {on
          ? `A buzz and a notification, once, when you are more than ${alertM} m from the trail: whenever your location is on with Tracknotes open, and with the screen locked only while a breadcrumb is recording. Change the distance in Settings → Breadcrumb tracks.`
          : 'A buzz and a notification when you go further from the trail than a distance you set (100 m to start with).'}
      </Text>
    </>
  );
}

function PrefStepper({
  prefKey,
  label,
  value,
}: {
  prefKey: NavNumberPref;
  label: string;
  value: string;
}) {
  const { colors } = useTheme();
  const current = useNavPrefsStore((s) => s[prefKey]);
  const setNumber = useNavPrefsStore((s) => s.setNumber);
  const { min, max, step } = NAV_PREF_LIMITS[prefKey];
  const button = (glyph: string, delta: number, disabled: boolean, a11y: string) => (
    <Pressable
      onPress={() => setNumber(prefKey, clampNavPref(prefKey, current + delta))}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.step,
        { borderColor: colors.border },
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      <Text style={[styles.stepGlyph, { color: colors.accent }]}>{glyph}</Text>
    </Pressable>
  );
  return (
    <View style={styles.settingRow}>
      <Text style={[styles.flex, styles.settingLabel, { color: colors.textPrimary }]}>{label}</Text>
      {button('−', -step, current <= min, `Less: ${label.toLowerCase()}`)}
      <Text style={[styles.stepValue, { color: colors.textPrimary }]}>{value}</Text>
      {button('+', step, current >= max, `More: ${label.toLowerCase()}`)}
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
    maxHeight: '90%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
  },
  title: {
    ...typography.titleLarge,
  },
  done: {
    minHeight: touchTarget.min,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  doneText: {
    ...typography.body,
    fontWeight: '600',
  },
  list: {
    flexGrow: 0,
  },
  listContent: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.lg,
    gap: spacing.sm,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  section: {
    ...typography.caption,
    fontWeight: '600',
    textTransform: 'uppercase',
    marginTop: spacing.md,
  },
  search: {
    ...typography.body,
    marginHorizontal: spacing.lg,
    marginVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    minHeight: touchTarget.min,
    borderWidth: 1,
    borderRadius: radii.md,
  },
  option: {
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    minHeight: touchTarget.min,
    justifyContent: 'center',
  },
  optionName: {
    ...typography.body,
  },
  note: {
    ...typography.caption,
  },
  toolRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: touchTarget.min,
    paddingVertical: spacing.xs,
  },
  flex: {
    flex: 1,
  },
  settings: {
    gap: spacing.sm,
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  settingLabel: {
    ...typography.bodySmall,
  },
  step: {
    width: touchTarget.min,
    height: touchTarget.min,
    borderRadius: radii.full,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepGlyph: {
    fontSize: glyphSizes.lg,
  },
  stepValue: {
    ...typography.dataSmall,
    minWidth: 64,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  disabled: {
    opacity: 0.35,
  },
  pressed: {
    opacity: 0.6,
  },
});
