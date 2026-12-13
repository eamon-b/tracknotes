/**
 * "For your watch": a stretch of the route as a file a GPS watch's phone app
 * can import, and the ways to hand it to that app.
 *
 * Opened from the Plan screen's Export section, and from the Day and Today
 * screens for that day. The hiker picks their watch brand (never guessed),
 * which fills the editable budget fields; then a range (a day of their own
 * plan, the next days, two waypoints, or the whole trail), the waypoint types
 * to include and, for Garmin, the format. "Make the file" builds it with
 * `@lib/watch-export` over the full-resolution track when the phone has it or
 * can fetch it (`plan-export-trail`), and shows what each file is made of.
 * Each file then has the hand-off buttons (`handoff.ts`), ordered for the
 * brand, and a line saying only what the app knows happened.
 *
 * Every figure here is the hiker's: the brand's preset is the initial value of
 * visible fields, and the FIT pace starts from the plan's pace input. The
 * brand, budget, checklist and format are kept per device
 * (`plan-inputs-store`), not in the synced plan.
 */

import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { File } from 'expo-file-system';
import { useLocalSearchParams } from 'expo-router';
import { formatDistance } from '@lib/format-distance';
import {
  UNSUPPORTED_WATCHES,
  WATCH_BRANDS,
  WATCH_BRAND_ORDER,
  watchBrandTestedNote,
  type WatchBrandId,
} from '@lib/watch-brands';
import {
  WATCH_BUDGET_MAX,
  WATCH_BUDGET_MIN,
  WATCH_FORMATS,
  WATCH_OFF_ROUTE_NOTE,
  WATCH_PACE_MAX_KMH,
  WATCH_PACE_MIN_KMH,
  WATCH_PACE_NOTE,
  WATCH_WAYPOINTS_NOTE,
  exportForWatch,
  type WatchBudget,
  type WatchExportFile,
  type WatchFormat,
} from '@lib/watch-export';
import { watchBudgetFor } from '@lib/watch-prefs';
import { WATCH_PRESETS, type WatchPreset } from '@lib/watch-route';
import { KeyboardAwareScrollView } from '../../navigation/KeyboardAwareScrollView';
import { useTrackFileDownloading, useTrackFileStatus } from '../../hooks/useTrackFileStatus';
import { downloadTrackFile } from '../../services/track-file';
import { selectPlan, usePlansStore } from '../../state/plans-store';
import { useSettingsStore } from '../../state/settings-store';
import { useTheme } from '../../theme';
import { radii, spacing, touchTarget, typography } from '../../tokens';
import { useGuide } from '../guide/GuideContext';
import { SegmentedControl } from '../guide/SegmentedControl';
import { PACE_KMH, computeResupplyPlan } from '../plan/plan-adapters';
import {
  planExportTrail,
  thinTrackFacts,
  thinTrackReason,
  thinTrackReasonText,
  type ThinTrackReason,
} from '../plan/plan-export-trail';
import { planGlance } from '../plan/plan-glance';
import { StepButton } from '../plan/PlanInputsCard';
import { selectPrefs, selectWatchPrefs, usePlanInputsStore } from '../plan/plan-inputs-store';
import { sectionOptions } from '../plan/plan-section';
import { sectionFromRouteParams, sectionOnRoute } from '../plan/today-plan';
import { usePlanBasis } from '../plan/use-plan-glance';
import { usePlanRoute } from '../plan/use-plan-route';
import { resupplyGroupsFor } from '../plan/use-planned-resupply';
import {
  HANDOFF_ACTION_LABELS,
  SAVE_FOLDER_HINT,
  handoffActions,
  runHandoff,
  type HandoffAction,
} from './handoff';
import { writeHandoffFiles } from './handoff-file';
import {
  WATCH_RANGE_LABELS,
  clampWatchRange,
  dayStartKmFromParams,
  formatLocalDateTime,
  initialWatchRange,
  leavesRoute,
  parseBudgetFigure,
  parseLocalDateTime,
  parsePaceKmh,
  resolveWatchRange,
  watchExportInput,
  watchFileLines,
  watchRangeModes,
  watchTypeRows,
  type WatchRangeChoice,
} from './watch-export-model';

export const WATCH_PICK_BRAND = 'Pick your watch to start. Tracknotes does not guess it.';
export const WATCH_EXPORT_FAILED = "Couldn't make the file. Please try again.";
export const WATCH_HANDOFF_FAILED = "That didn't work. Please try again.";
export const WATCH_FILE_STALE =
  'The settings or your plan changed after the last file was made, so it is no longer offered. Make the file again.';
export const WATCH_TRACK_ARRIVED =
  'The full track is on this phone now. Make the file again to use it.';
export const WATCH_MAKING = 'Making the file. A whole long trail can take a while.';

const BUDGET_FIELDS: { key: keyof WatchBudget; label: string }[] = [
  { key: 'maxTrackPoints', label: 'Track points' },
  { key: 'maxCoursePoints', label: 'Waypoints' },
  { key: 'courseNameChars', label: 'Route name length' },
  { key: 'pointNameChars', label: 'Waypoint name length' },
];

interface Prepared {
  /**
   * The settings the hiker had chosen when the button was pressed. The files
   * are offered only while the screen still shows the same ones. The state of
   * the track file is not among them: which track was used is recorded in
   * `thin`, so a track that downloads during or after the export does not
   * take the files away.
   */
  key: string;
  files: WatchExportFile[];
  written: File[];
  format: WatchFormat;
  /**
   * Set when the files came from the app's thinned track: what that track is
   * made of (`thinTrackFacts`) and why it was used, as it stood when they
   * were made. Null: made from the full track.
   */
  thin: { facts: string; reason: ThinTrackReason } | null;
}

/** Let the screen draw (the spinner, the line under it) before work that blocks the JS thread. */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve, 0));
  });
}

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function WatchExportScreen() {
  const { colors } = useTheme();
  const params = useLocalSearchParams<Record<string, string>>();
  // `dataVersion` is the copy of the trail on screen: the track file is asked for by it.
  const { trailId, direction, dataVersion } = useGuide();
  const units = useSettingsStore((s) => s.units);
  const saved = usePlansStore(selectPlan(trailId));
  const { trail, baseTrail } = usePlanRoute(saved);
  const { plan, options: planOptions } = usePlanBasis();

  const watch = usePlanInputsStore(selectWatchPrefs);
  const setBrand = usePlanInputsStore((s) => s.setWatchBrand);
  const setBudget = usePlanInputsStore((s) => s.setWatchBudget);
  const setExcludeTypes = usePlanInputsStore((s) => s.setWatchExcludeTypes);
  const setFormat = usePlanInputsStore((s) => s.setWatchFormat);
  const planPrefs = usePlanInputsStore(selectPrefs(trailId));
  const planPace = planPrefs.pace;

  // The hiker's resupply plan over the whole route, as the resupply screen
  // and the map's legs work it out: the document's selection, the device's
  // only while the document has none. With nothing chosen there are no stops
  // to name and no legs to offer ("every option" plans nothing).
  const chosenResupply = saved?.resupplyStops ?? planPrefs.resupplyStops;
  const resupplyGroups = useMemo(() => resupplyGroupsFor(trail), [trail]);
  const resupply = useMemo(
    () =>
      chosenResupply
        ? computeResupplyPlan(
            trail,
            null,
            {
              dailyHours: planPrefs.dailyHours,
              baseKmh: PACE_KMH[planPrefs.pace],
              longCarryDays: planPrefs.longCarryDays,
              foodGramsPerDay: planPrefs.foodGramsPerDay,
              resupplyStops: chosenResupply,
            },
            resupplyGroups,
          )
        : null,
    [
      trail,
      resupplyGroups,
      chosenResupply,
      planPrefs.dailyHours,
      planPrefs.pace,
      planPrefs.longCarryDays,
      planPrefs.foodGramsPerDay,
    ],
  );
  const resupplyStops = resupply?.stops ?? null;
  const legs = useMemo(() => resupply?.legs ?? [], [resupply]);

  // The days over the section the screen was opened with (the Plan screen's),
  // as the Day screen rebuilds them.
  const paramsKey = JSON.stringify(params);
  const opened = useMemo(
    () => ({ section: sectionFromRouteParams(params), dayStartKm: dayStartKmFromParams(params) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paramsKey],
  );
  const days = useMemo(
    () =>
      planGlance(
        trail,
        plan,
        planOptions,
        sectionOnRoute(opened.section, trail.track.totalDistance),
      ).days,
    [trail, plan, planOptions, opened.section],
  );
  const waypointOptions = useMemo(() => sectionOptions(trail), [trail]);

  const [picked, setPicked] = useState<WatchRangeChoice>(() =>
    initialWatchRange(days, waypointOptions.length, opened.dayStartKm),
  );
  const choice = clampWatchRange(picked, days.length, waypointOptions.length, legs.length);
  const setChoice = (patch: Partial<WatchRangeChoice>) => setPicked({ ...choice, ...patch });
  const modes = watchRangeModes(days.length, legs.length);
  const resolved = useMemo(
    () => resolveWatchRange(choice, trail, days, waypointOptions, legs),
    // `choice` is rebuilt each render from these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      choice.mode,
      choice.dayIndex,
      choice.dayCount,
      choice.legIndex,
      choice.fromIdx,
      choice.toIdx,
      trail,
      days,
      waypointOptions,
      legs,
    ],
  );
  const typeRows = useMemo(
    () => (resolved ? watchTypeRows({ trail, plan, planDays: days, resupplyStops, resolved }) : []),
    [trail, plan, days, resupplyStops, resolved],
  );

  // Field drafts. A budget draft is committed to the store the moment it is a
  // figure the field can hold; the pace and start belong to this visit.
  const [budgetDrafts, setBudgetDrafts] = useState<Partial<Record<keyof WatchBudget, string>>>({});
  const [asciiOverride, setAsciiOverride] = useState<Partial<Record<WatchFormat, boolean>>>({});
  const [paceDraft, setPaceDraft] = useState(() => String(PACE_KMH[planPace]));
  const [startDraft, setStartDraft] = useState(() => formatLocalDateTime(new Date()));

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, { text: string; failed: boolean }>>({});

  // The track file of the copy of the trail on screen: on the phone,
  // fetchable, or not to be had (and then why).
  const trackStatus = useTrackFileStatus(trailId, dataVersion);
  const trackDownloading = useTrackFileDownloading(trailId);
  const [trackError, setTrackError] = useState<string | null>(null);

  // A token for the route and plan the files would be made from: any change
  // to either makes a shown file stale.
  const basis = useMemo(() => ({}), [trail, plan, days, resupplyStops]); // eslint-disable-line react-hooks/exhaustive-deps
  const [basisAtPrepare, setBasisAtPrepare] = useState<object | null>(null);

  const brand = watch ? WATCH_BRANDS[watch.brand] : null;
  const format = watch?.format ?? 'gpx';
  const needsPace = WATCH_FORMATS[format].needsPace;
  const asciiNames = asciiOverride[format] ?? WATCH_FORMATS[format].asciiNames;
  const paceKmh = parsePaceKmh(paceDraft);
  const startTime = parseLocalDateTime(startDraft);
  // The first limit field holding something the field cannot take, if any.
  const badBudget = BUDGET_FIELDS.find(
    ({ key }) =>
      budgetDrafts[key] !== undefined && parseBudgetFigure(key, budgetDrafts[key]) === null,
  );

  const key = JSON.stringify([
    watch,
    choice,
    asciiNames,
    needsPace ? [paceKmh, startTime] : null,
    units,
  ]);
  // Nothing is offered while a new file is being made: the last one's cards
  // would sit under the spinner as if they were its result.
  const shown =
    !busy && prepared && prepared.key === key && basisAtPrepare === basis ? prepared : null;
  // Files were made and no longer match what the screen shows: say so in their place.
  const stale = !busy && prepared !== null && shown === null;

  // A brand's figures replace the last brand's, typed ones included.
  const pickBrand = (id: WatchBrandId) => {
    if (id !== watch?.brand) setBudgetDrafts({});
    setBrand(id);
  };

  const problem = !resolved
    ? 'Pick a range with some route in it.'
    : badBudget
      ? `${badBudget.label}: enter a whole number from ${WATCH_BUDGET_MIN[badBudget.key]} to ${WATCH_BUDGET_MAX[badBudget.key]}.`
      : needsPace && paceKmh === null
        ? `Enter your pace in km/h (${WATCH_PACE_MIN_KMH} to ${WATCH_PACE_MAX_KMH}): a FIT file states a time at every point.`
        : needsPace && startTime === null
          ? 'Enter the start as YYYY-MM-DD HH:MM.'
          : null;

  const prepare = async () => {
    if (!watch || !resolved || problem || busy) return;
    setBusy(true);
    setError(null);
    setResults({});
    try {
      // Reading the full track and then cutting and encoding the file both
      // block the JS thread, for seconds over a whole long trail: let the
      // spinner draw before each.
      await nextFrame();
      const exportTrail = await planExportTrail(
        trailId,
        baseTrail,
        trail,
        direction,
        saved,
        dataVersion,
      );
      await nextFrame();
      // Two waypoints are placed again on the trail the file is cut from.
      const onExportTrail =
        resolveWatchRange(choice, exportTrail.trail, days, waypointOptions, legs) ?? resolved;
      const files = exportForWatch(
        watchExportInput({
          trail: exportTrail.trail,
          plan,
          planDays: days,
          resolved: onExportTrail,
          prefs: watch,
          asciiNames,
          resupplyStops,
          ...(needsPace && paceKmh !== null && startTime !== null ? { paceKmh, startTime } : {}),
          units,
        }),
      );
      if (files.length === 0) throw new Error('There is no route in that range.');
      const written = writeHandoffFiles(
        files.map((file) => ({
          fileName: file.fileName,
          contents: file.contents,
          format: watch.format,
        })),
      );
      setBasisAtPrepare(basis);
      setPrepared({
        key,
        files,
        written,
        format: watch.format,
        thin: exportTrail.fullResolution
          ? null
          : {
              facts: thinTrackFacts(
                trail,
                onExportTrail.range.fromKm,
                onExportTrail.range.toKm,
                (km) => formatDistance(km, units),
              ),
              // Why this export fell back, as it stood when it asked.
              reason: exportTrail.reason ?? thinTrackReason(trailId, dataVersion),
            },
      });
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : WATCH_EXPORT_FAILED);
    } finally {
      setBusy(false);
    }
  };

  const act = async (action: HandoffAction, index: number) => {
    if (!shown || !watch || acting) return;
    const file = shown.written[index];
    setActing(`${index}:${action}`);
    try {
      const text = await runHandoff(action, file, shown.format, watch.brand);
      setResults((r) => ({ ...r, [file.name]: { text, failed: false } }));
    } catch (err) {
      const text = err instanceof Error && err.message ? err.message : WATCH_HANDOFF_FAILED;
      setResults((r) => ({ ...r, [file.name]: { text, failed: true } }));
    } finally {
      setActing(null);
    }
  };

  const downloadTrack = async () => {
    setTrackError(null);
    try {
      await downloadTrackFile(trailId, dataVersion);
    } catch (err) {
      setTrackError(
        err instanceof Error && err.message ? err.message : "Couldn't download the full track.",
      );
    }
  };

  const card = [styles.card, { backgroundColor: colors.surface, borderColor: colors.border }];
  const hint = [styles.hint, { color: colors.textSecondary }];
  const heading = [styles.heading, { color: colors.textPrimary }];
  const input = [
    styles.input,
    { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.background },
  ];

  // `one`: one choice of several (the brand), announced as a radio button;
  // otherwise a tick in a checklist.
  const chip = (
    label: string,
    selected: boolean,
    onPress: () => void,
    { a11y, one = false }: { a11y?: string; one?: boolean } = {},
  ) => (
    <Pressable
      key={label}
      onPress={onPress}
      accessibilityRole={one ? 'radio' : 'checkbox'}
      accessibilityLabel={a11y ?? label}
      accessibilityState={{ checked: selected }}
      style={[
        styles.chip,
        { borderColor: selected ? colors.accent : colors.border },
        selected && { backgroundColor: colors.accent },
      ]}
    >
      <Text style={[styles.chipText, { color: selected ? colors.accentText : colors.textPrimary }]}>
        {label}
      </Text>
    </Pressable>
  );

  // The Track card. Before a file is made it says what an export would use,
  // from the phone's state now. For a file made from the thinned track it
  // says why that export fell back (the reason recorded with the file) where
  // the state now cannot: the track did not match, the download was too slow
  // or failed. A track that has arrived since means the file can be made again.
  const onPhone = trackStatus.state === 'cached';
  const madeReason = shown?.thin?.reason ?? null;
  const mismatched = onPhone && madeReason === 'mismatch';
  const trackArrived = onPhone && madeReason !== null && !mismatched;
  const thinReason: ThinTrackReason | null = onPhone
    ? mismatched
      ? 'mismatch'
      : null
    : thinTrackReason(trailId, dataVersion);
  const canDownloadTrack = thinReason === 'not-downloaded';
  const madeLine =
    !onPhone && (madeReason === 'not-in-time' || madeReason === 'download-failed')
      ? thinTrackReasonText(madeReason)
      : null;
  const trackLine =
    thinReason === null
      ? trackArrived
        ? WATCH_TRACK_ARRIVED
        : 'The full track for this trail is on this phone.'
      : thinReason === 'not-downloaded'
        ? `The full track${trackStatus.state === 'available' ? ` (${megabytes(trackStatus.bytes)})` : ''} is not on this phone. Making the file fetches it when there is signal, or download it now.`
        : thinTrackReasonText(thinReason);

  // The limits against the brand's starting figures: the way back to them is
  // offered once a field differs, or holds something that is not a figure.
  const startingBudget = watch ? watchBudgetFor(watch.brand) : null;
  const budgetChanged =
    !!watch &&
    !!startingBudget &&
    BUDGET_FIELDS.some(
      ({ key: field }) =>
        watch.budget[field] !== startingBudget[field] ||
        (budgetDrafts[field] !== undefined && budgetDrafts[field] !== String(watch.budget[field])),
    );
  const resetBudget = () => {
    if (!startingBudget) return;
    setBudgetDrafts({});
    for (const { key: field } of BUDGET_FIELDS) setBudget(field, startingBudget[field]);
  };

  const preset: WatchPreset | null = brand ? WATCH_PRESETS[brand.preset] : null;
  // Anything that is not Android has the share sheet alone.
  const actions = handoffActions(
    Platform.OS === 'android' ? 'android' : 'ios',
    watch?.brand,
    shown?.format ?? format,
  );
  const day = days[choice.dayIndex];
  const from = waypointOptions[choice.fromIdx];
  const to = waypointOptions[choice.toIdx];

  return (
    <KeyboardAwareScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
    >
      <View style={card}>
        <Text style={heading}>Your watch</Text>
        <View style={styles.wrap} accessibilityRole="radiogroup">
          {WATCH_BRAND_ORDER.map((id: WatchBrandId) =>
            chip(WATCH_BRANDS[id].label, watch?.brand === id, () => pickBrand(id), { one: true }),
          )}
        </View>
        {!watch ? <Text style={hint}>{WATCH_PICK_BRAND}</Text> : null}
        {watch?.brand === 'other'
          ? UNSUPPORTED_WATCHES.map((entry) => (
              <Text key={entry.label} style={hint}>{`${entry.label}: ${entry.note}`}</Text>
            ))
          : null}
      </View>

      {watch && brand && preset ? (
        <>
          <View style={card}>
            <Text style={heading}>Range</Text>
            <SegmentedControl
              options={modes.map((mode) => ({ value: mode, label: WATCH_RANGE_LABELS[mode] }))}
              value={choice.mode}
              onChange={(mode) => setChoice({ mode })}
            />
            {(choice.mode === 'day' || choice.mode === 'days') && day ? (
              <Stepper
                label={choice.mode === 'days' ? 'From' : 'Day'}
                value={`Day ${day.dayNumber}`}
                detail={`${day.startName} → ${day.endName}`}
                canPrev={choice.dayIndex > 0}
                canNext={choice.dayIndex < days.length - 1}
                onPrev={() => setChoice({ dayIndex: choice.dayIndex - 1 })}
                onNext={() => setChoice({ dayIndex: choice.dayIndex + 1 })}
              />
            ) : null}
            {choice.mode === 'days' ? (
              <Stepper
                label="Days"
                value={`${choice.dayCount} days`}
                canPrev={choice.dayCount > 2}
                canNext={choice.dayIndex + choice.dayCount < days.length}
                onPrev={() => setChoice({ dayCount: choice.dayCount - 1 })}
                onNext={() => setChoice({ dayCount: choice.dayCount + 1 })}
              />
            ) : null}
            {choice.mode === 'leg' && legs[choice.legIndex] ? (
              <Stepper
                label="Resupply leg"
                value={`Leg ${choice.legIndex + 1} of ${legs.length}`}
                detail={`${legs[choice.legIndex].fromName} → ${legs[choice.legIndex].toName}`}
                canPrev={choice.legIndex > 0}
                canNext={choice.legIndex < legs.length - 1}
                onPrev={() => setChoice({ legIndex: choice.legIndex - 1 })}
                onNext={() => setChoice({ legIndex: choice.legIndex + 1 })}
              />
            ) : null}
            {choice.mode === 'between' ? (
              <>
                <Stepper
                  label="Start"
                  value={from?.name ?? '—'}
                  detail={from ? formatDistance(from.km, units) : undefined}
                  canPrev={choice.fromIdx > 0}
                  canNext={choice.fromIdx < choice.toIdx - 1}
                  onPrev={() => setChoice({ fromIdx: choice.fromIdx - 1 })}
                  onNext={() => setChoice({ fromIdx: choice.fromIdx + 1 })}
                />
                <Stepper
                  label="End"
                  value={to?.name ?? '—'}
                  detail={to ? formatDistance(to.km, units) : undefined}
                  canPrev={choice.toIdx > choice.fromIdx + 1}
                  canNext={choice.toIdx < waypointOptions.length - 1}
                  onPrev={() => setChoice({ toIdx: choice.toIdx - 1 })}
                  onNext={() => setChoice({ toIdx: choice.toIdx + 1 })}
                />
              </>
            ) : null}
            {resolved ? (
              <Text style={hint}>
                {`${resolved.label} · ${formatDistance(resolved.range.toKm - resolved.range.fromKm, units)} of route`}
              </Text>
            ) : null}
            {choice.mode === 'whole' ? (
              <Text style={hint}>
                A whole long trail in one file is cut down to the track points limit below, so it
                follows the route loosely. The file says by how much once it is made.
              </Text>
            ) : null}
            {resolved && leavesRoute(resolved.days) ? (
              <Text style={hint}>{WATCH_OFF_ROUTE_NOTE}</Text>
            ) : null}
            <Text style={hint}>A break in the route, such as a ferry, starts a new file.</Text>
          </View>

          <View style={card}>
            <Text style={heading}>Limits for this watch</Text>
            <Text style={hint}>
              {`Starting figures for ${preset.label}. Change any of them to suit your watch.`}
            </Text>
            <View style={styles.fields}>
              {BUDGET_FIELDS.map(({ key: field, label }) => (
                <View key={field} style={styles.field}>
                  <Text style={hint}>{label}</Text>
                  <TextInput
                    value={budgetDrafts[field] ?? String(watch.budget[field])}
                    onChangeText={(text) => {
                      setBudgetDrafts((d) => ({ ...d, [field]: text }));
                      const value = parseBudgetFigure(field, text);
                      if (value !== null) setBudget(field, value);
                    }}
                    keyboardType="number-pad"
                    accessibilityLabel={label}
                    style={input}
                  />
                </View>
              ))}
            </View>
            {'note' in preset && preset.note ? <Text style={hint}>{preset.note}</Text> : null}
            {'olderModels' in preset && preset.olderModels ? (
              <Pressable
                onPress={() => {
                  const older = preset.olderModels as NonNullable<WatchPreset['olderModels']>;
                  setBudgetDrafts((d) => ({ ...d, maxTrackPoints: undefined }));
                  setBudget('maxTrackPoints', older.maxTrackPoints);
                }}
                accessibilityRole="button"
                style={[styles.button, { borderColor: colors.border }]}
              >
                <Text style={[styles.buttonText, { color: colors.textPrimary }]}>
                  {`${preset.olderModels.label}: use ${preset.olderModels.maxTrackPoints} track points`}
                </Text>
              </Pressable>
            ) : null}
            {budgetChanged ? (
              <Pressable
                onPress={resetBudget}
                accessibilityRole="button"
                accessibilityLabel="Reset limits"
                style={[styles.button, { borderColor: colors.border }]}
              >
                <Text style={[styles.buttonText, { color: colors.textPrimary }]}>
                  {`Back to the starting figures for ${preset.label}`}
                </Text>
              </Pressable>
            ) : null}
            {brand.models ? <Text style={hint}>{brand.models}</Text> : null}
          </View>

          <View style={card}>
            <Text style={heading}>Waypoints</Text>
            {typeRows.length === 0 ? (
              <Text style={hint}>The route passes no waypoints in this range.</Text>
            ) : (
              <View style={styles.wrap}>
                {typeRows.map((row) => {
                  const included = !watch.excludeTypes.includes(row.type);
                  return chip(
                    `${row.label} × ${row.count}`,
                    included,
                    () =>
                      setExcludeTypes(
                        included
                          ? [...watch.excludeTypes, row.type]
                          : watch.excludeTypes.filter((type) => type !== row.type),
                      ),
                    { a11y: `Include ${row.label}` },
                  );
                })}
              </View>
            )}
            <Text style={hint}>
              Your plan’s night stops and resupply stops are always included.
            </Text>
            <Text style={hint}>{WATCH_WAYPOINTS_NOTE}</Text>
          </View>

          <View style={card}>
            <Text style={heading}>File</Text>
            {brand.formats.length > 1 ? (
              <SegmentedControl
                options={brand.formats.map((f) => ({ value: f, label: WATCH_FORMATS[f].label }))}
                value={format}
                onChange={setFormat}
              />
            ) : (
              <Text style={hint}>{`${WATCH_FORMATS[format].label} file`}</Text>
            )}
            <View style={styles.switchRow}>
              <Text style={[styles.switchLabel, { color: colors.textPrimary }]}>
                Plain letters in names (Ōtaki as Otaki)
              </Text>
              <Switch
                value={asciiNames}
                onValueChange={(value) => setAsciiOverride((o) => ({ ...o, [format]: value }))}
                accessibilityLabel="Plain letters in names"
              />
            </View>
            {needsPace ? (
              <>
                <View style={styles.fields}>
                  <View style={styles.field}>
                    <Text style={hint}>Pace (km/h)</Text>
                    <TextInput
                      value={paceDraft}
                      onChangeText={setPaceDraft}
                      keyboardType="decimal-pad"
                      accessibilityLabel="Pace in km/h"
                      style={input}
                    />
                  </View>
                  <View style={styles.field}>
                    <Text style={hint}>Start</Text>
                    <TextInput
                      value={startDraft}
                      onChangeText={setStartDraft}
                      placeholder="YYYY-MM-DD HH:MM"
                      placeholderTextColor={colors.textSecondary}
                      accessibilityLabel="Start date and time"
                      style={input}
                    />
                  </View>
                </View>
                <Text style={hint}>
                  {`${WATCH_PACE_NOTE} It starts from your plan’s pace. ${
                    resolved && resolved.days.length > 0
                      ? 'Times allow for the climb, as your day cards do.'
                      : 'Times are that pace over the distance, with nothing added for climb.'
                  }`}
                </Text>
              </>
            ) : null}
          </View>

          <View style={card}>
            <Text style={heading}>Track</Text>
            {shown?.thin ? (
              <Text style={hint}>
                {`This file is made from the app’s reduced track: ${shown.thin.facts}.`}
              </Text>
            ) : null}
            {madeLine ? <Text style={hint}>{madeLine}</Text> : null}
            <Text style={hint}>{trackLine}</Text>
            {canDownloadTrack ? (
              <Pressable
                onPress={() => void downloadTrack()}
                disabled={trackDownloading}
                accessibilityRole="button"
                accessibilityLabel="Download full track"
                accessibilityState={{ disabled: trackDownloading, busy: trackDownloading }}
                style={[styles.button, { borderColor: colors.border }]}
              >
                {trackDownloading ? (
                  <ActivityIndicator color={colors.textPrimary} />
                ) : (
                  <Text style={[styles.buttonText, { color: colors.textPrimary }]}>
                    Download full track
                  </Text>
                )}
              </Pressable>
            ) : null}
            {trackError ? (
              <Text style={[styles.hint, { color: colors.danger }]} accessibilityRole="alert">
                {trackError}
              </Text>
            ) : null}
          </View>

          <Pressable
            onPress={() => void prepare()}
            disabled={busy || problem !== null}
            accessibilityRole="button"
            accessibilityLabel="Make the file"
            accessibilityState={{ disabled: busy || problem !== null, busy }}
            style={[
              styles.primary,
              { backgroundColor: colors.accent },
              (busy || problem !== null) && styles.disabled,
            ]}
          >
            {busy ? (
              <ActivityIndicator color={colors.accentText} />
            ) : (
              <Text style={[styles.buttonText, { color: colors.accentText }]}>Make the file</Text>
            )}
          </Pressable>
          {busy ? (
            <Text style={hint} accessibilityLiveRegion="polite">
              {WATCH_MAKING}
            </Text>
          ) : null}
          {problem ? <Text style={hint}>{problem}</Text> : null}
          {stale ? (
            <Text
              style={[styles.hint, { color: colors.textPrimary }]}
              accessibilityLiveRegion="polite"
            >
              {WATCH_FILE_STALE}
            </Text>
          ) : null}
          {error ? (
            <Text style={[styles.hint, { color: colors.danger }]} accessibilityRole="alert">
              {error}
            </Text>
          ) : null}

          {shown?.files.map((file, index) => {
            const result = results[shown.written[index].name];
            return (
              <View key={file.fileName} style={card}>
                <Text style={heading}>{file.courseName}</Text>
                <Text style={hint}>
                  {file.stats.part
                    ? `File ${file.stats.part.index + 1} of ${file.stats.part.count} · ${file.fileName}`
                    : file.fileName}
                </Text>
                {watchFileLines(file, units).map((line) => (
                  <Text key={line} style={hint}>
                    {line}
                  </Text>
                ))}
                <View style={styles.wrap}>
                  {actions.map((action) => (
                    <Pressable
                      key={action}
                      onPress={() => void act(action, index)}
                      disabled={acting !== null}
                      accessibilityRole="button"
                      accessibilityLabel={`${HANDOFF_ACTION_LABELS[action]} ${file.fileName}`}
                      accessibilityState={{
                        disabled: acting !== null,
                        busy: acting === `${index}:${action}`,
                      }}
                      style={[styles.button, { borderColor: colors.border }]}
                    >
                      {acting === `${index}:${action}` ? (
                        <ActivityIndicator color={colors.textPrimary} />
                      ) : (
                        <Text style={[styles.buttonText, { color: colors.textPrimary }]}>
                          {HANDOFF_ACTION_LABELS[action]}
                        </Text>
                      )}
                    </Pressable>
                  ))}
                </View>
                {Platform.OS === 'android' && actions.includes('save') ? (
                  <Text style={hint}>{SAVE_FOLDER_HINT}</Text>
                ) : null}
                {result ? (
                  <Text
                    style={[
                      styles.hint,
                      { color: result.failed ? colors.danger : colors.textPrimary },
                    ]}
                    accessibilityRole={result.failed ? 'alert' : undefined}
                    accessibilityLiveRegion="polite"
                  >
                    {result.text}
                  </Text>
                ) : null}
              </View>
            );
          })}

          <View style={card}>
            <Text style={heading}>
              {brand.app ? `Then, in ${brand.app}` : `Then, for ${brand.label}`}
            </Text>
            {(format === 'fit' && brand.fitSteps ? brand.fitSteps : brand.steps).map((step, i) => (
              <Text key={step} style={[styles.step, { color: colors.textPrimary }]}>
                {`${i + 1}. ${step}`}
              </Text>
            ))}
            {format !== 'fit' && brand.fallback ? <Text style={hint}>{brand.fallback}</Text> : null}
            {watchBrandTestedNote(brand) ? (
              <Text style={hint}>{watchBrandTestedNote(brand)}</Text>
            ) : null}
          </View>
        </>
      ) : null}
    </KeyboardAwareScrollView>
  );
}

function Stepper({
  label,
  value,
  detail,
  canPrev,
  canNext,
  onPrev,
  onNext,
}: {
  label: string;
  value: string;
  detail?: string;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.stepper}>
      <StepButton
        label="◀"
        accessibilityLabel={`Previous ${label}`}
        disabled={!canPrev}
        onPress={onPrev}
      />
      <View style={styles.stepperBody}>
        <Text style={[styles.hint, { color: colors.textSecondary }]}>{label}</Text>
        <Text style={[styles.stepperValue, { color: colors.textPrimary }]} numberOfLines={1}>
          {value}
        </Text>
        {detail ? (
          <Text style={[styles.hint, { color: colors.textSecondary }]} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
      <StepButton
        label="▶"
        accessibilityLabel={`Next ${label}`}
        disabled={!canNext}
        onPress={onNext}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing.lg, gap: spacing.lg },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.lg,
    padding: spacing.lg,
    gap: spacing.md,
  },
  heading: { ...typography.titleSmall },
  hint: { ...typography.bodySmall },
  step: { ...typography.body },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    minHeight: touchTarget.min,
    paddingHorizontal: spacing.md,
    justifyContent: 'center',
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipText: { ...typography.bodySmall },
  fields: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  field: { flexGrow: 1, flexBasis: '45%', gap: spacing.xs },
  input: {
    ...typography.body,
    minHeight: touchTarget.min,
    paddingHorizontal: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.sm,
    fontVariant: ['tabular-nums'],
  },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  switchLabel: { ...typography.bodySmall, flex: 1 },
  button: {
    minHeight: touchTarget.min,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
  },
  primary: {
    minHeight: touchTarget.min,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: { ...typography.titleSmall },
  disabled: { opacity: 0.5 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  stepperBody: { flex: 1, alignItems: 'center', gap: spacing.xs },
  stepperValue: { ...typography.titleSmall, textAlign: 'center' },
});
