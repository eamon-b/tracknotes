/**
 * Plan screen — the day planner.
 *
 * The plan is a document now (`@lib/plan-types` `PlanDocument`), one per trail,
 * stored in SQLite and edited only by tapping places on and off the Stops list.
 * Nothing on this screen generates a split by itself: the day cards are
 * `computePlanDays` over the stops the hiker chose. That is the whole point of
 * the rebuild — the old screen recomputed its own boundaries on every input
 * change, so there was nothing a hiker could hold on to.
 *
 * Most planning happens a few days at a time from wherever the hiker is, so
 * (issue 81):
 * - the "Next days" card suggests ranked alternative plans for the next few
 *   nights from the GPS km (else the last stop), by hours and pace or by
 *   distance/climb/hours ranges (`@lib/day-suggest`). Nothing is applied until
 *   the hiker picks one, and applying replaces only the stops in its window;
 * - the stretch after the last stop is "not planned yet" rather than one huge
 *   final day (`splitUnplannedTail`);
 * - with a GPS fix the screen scrolls to a "You are here" divider in the
 *   Stops list.
 *
 * Direction still belongs to the guide. The guide trail is direction-applied,
 * while stops are stored NOBO-absolute (`@lib/plan-direction`), so the screen
 * converts at the edges (`plan-stops.ts`) and keeps the document's `direction`
 * in step with the guide's — flipping direction never moves a stop.
 *
 * The plan's settings — name, start date, section, pace and daily hours — are
 * entered once and then rarely touched, so they live behind one summary row
 * (and the ⚙ in the header) that opens `PlanSettingsSheet`, and the Next days
 * card starts folded. The screen opens on the summary stats, the days and the
 * stops, not on a screenful of inputs to scroll past.
 *
 * The section steppers, pace and daily hours stay. Pace and hours drive the
 * Naismith estimates on the day cards and the Next days suggestions; the
 * section scopes the whole screen, including the water card and the Resupply
 * row under the settings summary — the way into the resupply planner
 * (`resupply.tsx`), which is handed the section as route params.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View, type HostInstance, type ScrollViewInstance } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { formatDistance, formatElevation } from '@lib/format-distance';
import { canExportIcs, type PlanExportTrail } from '@lib/plan-export';
import { poisBetween } from '@lib/poi-display';
import { routeBreakStarts } from '@lib/route-breaks';
import { trailElevationIsUsable } from '@lib/elevation-backfill';
import { getDirectionLabel } from '@lib/plan-direction';
import { finalDayMaxHours } from '@lib/plan-suggest';
import type { PlanTrail } from '@lib/day-calculator';
import { isSearchable, type SuggestDaysResult, type SuggestedPlan } from '@lib/day-suggest';
import type { PlanDocument, SectionConfig } from '@lib/plan-types';
import {
  alternateMarkers,
  editPlanOnRoute,
  planToRoute,
  setPlanAlternate,
} from '@lib/plan-alternates';
import { planStopIssues, stopIssuesNotice, type StopIssuesTrail } from '@lib/plan-stop-issues';
import {
  computePlanDays,
  refreshStopKms,
  removeStoredStop,
  setDirection,
  setNights,
  setPlanName,
  setStartDate,
  startZeroDaysOf,
  setStopBooked,
  setStopNote,
  splitUnplannedTail,
  toggleStop,
} from '@lib/plan-editor';
import { useTheme } from '../../../src/theme';
import {
  HeaderActions,
  HeaderIconButton,
  headerRightOptions,
} from '../../../src/navigation/HeaderIconButton';
import { KeyboardAwareScrollView } from '../../../src/navigation/KeyboardAwareScrollView';
import { radii, spacing, typography } from '../../../src/tokens';
import { useSettingsStore } from '../../../src/state/settings-store';
import {
  selectPlan,
  selectPlanError,
  selectPlans,
  usePlansStore,
} from '../../../src/state/plans-store';
import { PlanSwitcherCard } from '../../../src/features/plan/PlanSwitcherCard';
import { isServerKnown } from '../../../src/services/server-trails';
import { canAddPlan, planLabel, sortPlans } from '@lib/plan-list';
import { selectAuthError, useIdentityStore } from '../../../src/state/identity-store';
import { useGuide } from '../../../src/features/guide/GuideContext';
import { useGuidePositionContext } from '../../../src/features/guide/GuidePositionContext';
import {
  campKmsOf,
  computePlanExtras,
  computeResupplyPlan,
  PACE_KMH,
  toPlanDay,
  type PlanDay,
} from '../../../src/features/plan/plan-adapters';
import {
  planDirectionOf,
  stopAtActiveKm,
  stopCandidates,
  stopKeyOf,
  stopLegs,
  stopRowKeys,
  toggleTargetOf,
  withStopRows,
  type StopCandidate,
} from '../../../src/features/plan/plan-stops';
import {
  applySuggestion,
  defaultSuggestPrefs,
  suggestNextDays,
  suggestionCriteria,
  suggestionStart,
  type SearchCandidate,
  type SuggestStart,
} from '../../../src/features/plan/plan-suggest';
import { NextDaysCard } from '../../../src/features/plan/NextDaysCard';
import {
  plannableTrail,
  routeKmOfFix,
  usePlanRoute,
} from '../../../src/features/plan/use-plan-route';
import { sectionOptions, trailEndName } from '../../../src/features/plan/plan-section';
import { plannedWalkedKm } from '../../../src/features/plan/plan-glance';
import { resupplyGroupsFor } from '../../../src/features/plan/use-planned-resupply';
import { selectPrefs, usePlanInputsStore } from '../../../src/features/plan/plan-inputs-store';
import { usePlanSyncError } from '../../../src/features/plan/use-plan-sync-error';
import { PlanHeaderCard } from '../../../src/features/plan/PlanHeaderCard';
import { PlanInputsCard } from '../../../src/features/plan/PlanInputsCard';
import {
  PlanSettingsSheet,
  PlanSettingsSummary,
} from '../../../src/features/plan/PlanSettingsSheet';
import { DaySplitList } from '../../../src/features/plan/DaySplitList';
import { dayRouteParams } from '../../../src/features/plan/today-plan';
import { PoiFilterChips } from '../../../src/features/plan/PoiFilterChips';
import { useVisiblePois } from '../../../src/features/guide/use-visible-pois';
import { useShowOnMap } from '../../../src/features/guide/ShowOnMap';
import { placeOffTrailMeters } from '../../../src/features/guide/waypoint-detail';
import { StopsSection } from '../../../src/features/plan/StopsSection';
import { ResupplyEntryRow } from '../../../src/features/plan/ResupplyEntryRow';
import {
  resupplyEntryText,
  startZeroDaysStepEditor,
  undecidedCount,
} from '../../../src/features/plan/resupply-planner';
import { WaterCarryCard } from '../../../src/features/plan/WaterCarryCard';
import { PlanThresholdsCard } from '../../../src/features/plan/PlanThresholdsCard';
import { StopIssuesCard } from '../../../src/features/plan/StopIssuesCard';
import { dayEndWarning, stopIssueRows } from '../../../src/features/plan/stop-issues';
import { flushDraftFields } from '../../../src/features/plan/use-draft-field';
import { PlanUndoBar } from '../../../src/features/plan/PlanUndoBar';
import {
  applyUndoable,
  canUndo,
  undoEditor,
  type PlanUndo,
} from '../../../src/features/plan/plan-undo';
import { PlanExportCard } from '../../../src/features/plan/PlanExportCard';
import { sharePlanExport, type PlanExportKind } from '../../../src/features/plan/plan-export-share';
import { planExportTrail, thinTrackNote } from '../../../src/features/plan/plan-export-trail';
import { watchExportRouteParams } from '../../../src/features/watch-export/watch-export-model';

const NO_KEYS: ReadonlySet<string> = new Set();

export default function PlanScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const { trailId, direction, dataUpdatedAt, dataVersion } = useGuide();
  const showOnMap = useShowOnMap(trailId);
  const units = useSettingsStore((s) => s.units);
  const planDirection = planDirectionOf(direction);

  const plan = usePlansStore(selectPlan(trailId));
  // The route the plan walks: the guide trail with the plan's alternates
  // spliced in, in route km. Everything below measures along it; the stored
  // document is converted to it (`planToRoute`) and every edit back from it.
  const { route, trail, baseTrail } = usePlanRoute(plan);
  const hydratePlan = usePlansStore((s) => s.hydrate);
  const applyEdit = usePlansStore((s) => s.apply);
  // The trail's named plans (#400): the list for the switcher, and its actions.
  const storedPlans = usePlansStore(selectPlans(trailId));
  const switchPlan = usePlansStore((s) => s.switchPlan);
  const createPlan = usePlansStore((s) => s.createPlan);
  const duplicateStoredPlan = usePlansStore((s) => s.duplicatePlan);
  const deleteStoredPlan = usePlansStore((s) => s.deletePlan);

  useEffect(() => {
    void hydratePlan(trailId);
  }, [hydratePlan, trailId]);

  const prefs = usePlanInputsStore(selectPrefs(trailId));
  const setDailyHours = usePlanInputsStore((s) => s.setDailyHours);
  const setPace = usePlanInputsStore((s) => s.setPace);
  const setThreshold = usePlanInputsStore((s) => s.setThreshold);
  const setSuggestPrefs = usePlanInputsStore((s) => s.setSuggestPrefs);
  const position = useGuidePositionContext();
  // Only an on-trail fix is a place to plan from; off-trail km is the nearest
  // point of a trail the hiker is not on. The guide snaps to the main route,
  // so once the plan takes an alternate the fix is snapped again to the route
  // as planned: its km is what the Stops list and Next days read, and a hiker
  // walking the alternate is on it, not off the main route.
  const { status: fixStatus, currentKm: guideKm, position: fix } = position;
  const currentKm = useMemo(
    () => routeKmOfFix({ status: fixStatus, currentKm: guideKm, position: fix }, route, trail),
    [fixStatus, guideKm, fix, route, trail],
  );

  // The two ways a plan can be out of step with itself, in the order that
  // matters: an edit this screen refused, then a write the server did.
  const editError = usePlansStore(selectPlanError(trailId));
  const syncError = usePlanSyncError(plan?.id);
  const authError = useIdentityStore(selectAuthError);
  const notice = planNotice(editError, syncError, authError);

  // Waypoints bracketed by synthetic termini so the default section is the whole
  // track (0 → totalDistance) and both trail ends are reachable — see
  // plan-section.ts. The list is rebuilt per direction (the guide trail is
  // direction-applied), so a flip re-brackets correctly.
  const options = useMemo(() => sectionOptions(trail), [trail]);
  const lastIdx = Math.max(0, options.length - 1);

  // Section is local (direction-safe): the picked indices only mean anything
  // against the option list they were picked from, so they are stamped with it
  // and fall back to the full trail *during render* when it changes — a
  // direction flip changes the km behind every index, and an effect-driven
  // reset would show one render of the old indices against the new options.
  // A data update can move or rename waypoints without changing their count,
  // so the data's own stamp is in the key too.
  const optionsKey = `${direction}:${dataUpdatedAt ?? ''}:${options.length}:${route.alternates.map((a) => a.name).join('|')}`;
  const [section, setSection] = useState({ key: optionsKey, startIdx: 0, endIdx: lastIdx });
  const active =
    section.key === optionsKey ? section : { key: optionsKey, startIdx: 0, endIdx: lastIdx };
  const { startIdx, endIdx } = active;
  const setStartIdx = (idx: number) => setSection({ ...active, startIdx: idx });
  const setEndIdx = (idx: number) => setSection({ ...active, endIdx: idx });
  const resetSection = () => setSection({ key: optionsKey, startIdx: 0, endIdx: lastIdx });

  const startOption = options[startIdx];
  const endOption = options[endIdx];
  // A trail end is named as every other surface names it (`trailEndName`, as
  // `planGlance` does): the stepper's first option can be a synthetic "Trail
  // start", or a waypoint a hair from the end that another one is nearer to.
  const sectionConfig: SectionConfig = {
    startKm: startOption?.km ?? 0,
    endKm: endOption?.km ?? trail.track.totalDistance,
    startName: startOption && startIdx > 0 ? startOption.name : trailEndName(trail, 'start'),
    endName: endOption && endIdx < lastIdx ? endOption.name : trailEndName(trail, 'end'),
  };
  const baseKmh = PACE_KMH[prefs.pace];
  const isFullTrail = options.length < 2 || (startIdx === 0 && endIdx === lastIdx);
  const sectionLabel = isFullTrail
    ? 'Whole trail'
    : `${sectionConfig.startName} → ${sectionConfig.endName}`;
  const directionLabel = getDirectionLabel(trail.config.direction, planDirection, {
    default: 'Start → End',
    reversed: 'End → Start',
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [nextDaysOpen, setNextDaysOpen] = useState(false);

  // The document the screen renders. A trail with no plan yet shows an empty
  // one (the whole section as a single day) rather than a blank screen — the
  // real document is minted by the first edit, so an untouched guide never
  // accumulates a plan to sync.
  //
  // Its direction is forced to the guide's for THIS render. The effect below
  // persists that, but an effect runs after the paint, and rendering one frame
  // of stops mirrored about the wrong end would visibly jump.
  const storedDisplayPlan = useMemo<PlanDocument>(() => {
    const base: PlanDocument = plan ?? {
      id: '',
      trailId,
      name: '',
      direction: planDirection,
      startDate: null,
      stops: [],
      updatedAt: '',
      version: 1,
    };
    return base.direction === planDirection ? base : { ...base, direction: planDirection };
  }, [plan, planDirection, trailId]);
  // The same document in route km, for the calculators and the Stops list.
  const displayPlan = useMemo(
    () => planToRoute(storedDisplayPlan, route),
    [storedDisplayPlan, route],
  );

  useEffect(() => {
    if (plan && plan.direction !== planDirection) {
      void applyEdit(trailId, (p) => setDirection(p, planDirection));
    }
  }, [applyEdit, plan, planDirection, trailId]);

  const validSection = sectionConfig.endKm > sectionConfig.startKm && options.length >= 2;

  // Camp/hut km (a town stop is a stop, not a campsite), used only to pick the
  // day card's end glyph.
  const campKms = useMemo(() => campKmsOf(trail), [trail]);

  const days = useMemo<PlanDay[]>(() => {
    if (!validSection) return [];
    const computed = computePlanDays(trail as unknown as PlanTrail, displayPlan, {
      baseKmh,
      section: sectionConfig,
    });
    return computed.map((day) => toPlanDay(day, sectionConfig.endKm, campKms));
    // sectionConfig is rebuilt each render from these four primitives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    trail,
    displayPlan,
    baseKmh,
    validSection,
    campKms,
    sectionConfig.startKm,
    sectionConfig.endKm,
    sectionConfig.startName,
    sectionConfig.endName,
  ]);

  // The last stop onwards is a day only once it fits in one — the hiker's own
  // hours plus the same final-day allowance the splitter always granted.
  const { days: plannedDays, unplanned } = useMemo(
    () => splitUnplannedTail(days, finalDayMaxHours(prefs.dailyHours)),
    [days, prefs.dailyHours],
  ) as { days: PlanDay[]; unplanned: PlanDay | null };
  // The OSM POIs along the planned days: every one for the filter chips' counts,
  // the ones the guide's filter shows for each day card's "along the way" line.
  const visiblePois = useVisiblePois(trail);
  const planPois = useMemo(
    () =>
      plannedDays.length === 0
        ? []
        : poisBetween(
            trail.pois,
            plannedDays[0].startKm,
            plannedDays[plannedDays.length - 1].endKm,
          ),
    [trail.pois, plannedDays],
  );

  // The stops a data update left without a place: kept on screen and named
  // (`@lib/plan-stop-issues`), never moved or dropped for the hiker. Judged
  // after the same refresh the guide applies on load, so a stop it is about to
  // move with its place is not flagged for the moment before it lands.
  const stopIssues = useMemo(
    () =>
      planStopIssues(
        refreshStopKms(storedDisplayPlan, baseTrail, { dataUpdatedAt }),
        baseTrail as unknown as StopIssuesTrail,
        { route, dataUpdatedAt },
      ),
    [storedDisplayPlan, baseTrail, route, dataUpdatedAt],
  );
  const stopIssueList = useMemo(
    () => stopIssueRows(stopIssues, plannedDays, planDirection, route.totalDistance),
    [stopIssues, plannedDays, planDirection, route.totalDistance],
  );
  const endWarning = useMemo(
    () => dayEndWarning(stopIssues, planDirection, route.totalDistance),
    [stopIssues, planDirection, route.totalDistance],
  );

  // How far each place is from the route as planned, for the Stops rows' badges.
  const offTrailById = useMemo(() => placeOffTrailMeters(trail).byId, [trail]);

  // Walked km, off-route walks included — the figure the glance sheet shows.
  const plannedKm = plannedWalkedKm(plannedDays);
  const effectiveDailyKm = plannedDays.length > 0 ? plannedKm / plannedDays.length : 0;

  // The resupply selection is the document's (the web writes the same field);
  // the device-local one is only what a build before that left behind.
  const resupplyStops = displayPlan.resupplyStops ?? prefs.resupplyStops;

  // Grouping the trail's resupply options is not free (the CDT has 60-odd), and
  // depends on the trail alone: once per trail, not once per input change.
  const resupplyGroups = useMemo(() => resupplyGroupsFor(trail), [trail]);

  const extras = useMemo(
    () =>
      computePlanExtras(
        trail,
        sectionConfig,
        {
          dailyHours: prefs.dailyHours,
          baseKmh,
          thresholds: {
            dryStretchKm: prefs.dryStretchKm,
            foodGramsPerDay: prefs.foodGramsPerDay,
            longCarryDays: prefs.longCarryDays,
          },
          // No camp plan: nothing reads a leg's arrival day, and the plan's rest
          // days beside the resupply zero days would count the same days twice.
          resupplyStops,
          zeroDays: displayPlan.resupplyZeroDays,
          startZeroDays: displayPlan.startZeroDays,
        },
        resupplyGroups,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      trail,
      resupplyGroups,
      sectionConfig.startKm,
      sectionConfig.endKm,
      sectionConfig.startName,
      sectionConfig.endName,
      prefs.dailyHours,
      baseKmh,
      prefs.dryStretchKm,
      prefs.foodGramsPerDay,
      prefs.longCarryDays,
      resupplyStops,
      displayPlan.resupplyZeroDays,
      displayPlan.startZeroDays,
    ],
  );

  // The Resupply row. A section that is no range (start at or past the end)
  // opens the resupply screen on the whole trail, so the row is worked out —
  // and labelled — for the whole trail too, rather than reading "Choose where
  // to resupply" over a screen of real figures.
  const resupplyEntrySummary = useMemo(
    () =>
      validSection
        ? extras.resupplyPlanSummary
        : computeResupplyPlan(
            trail,
            null,
            {
              dailyHours: prefs.dailyHours,
              baseKmh,
              longCarryDays: prefs.longCarryDays,
              foodGramsPerDay: prefs.foodGramsPerDay,
              resupplyStops,
              zeroDays: displayPlan.resupplyZeroDays,
              startZeroDays: displayPlan.startZeroDays,
            },
            extras.resupplyGroups,
          ).summary,
    [
      validSection,
      extras,
      trail,
      prefs.dailyHours,
      baseKmh,
      prefs.longCarryDays,
      prefs.foodGramsPerDay,
      resupplyStops,
      displayPlan.resupplyZeroDays,
      displayPlan.startZeroDays,
    ],
  );

  // Export: the plan as the screen shows it — the route-km document, the route
  // as planned, the day cards — and only a resupply selection the hiker made
  // (an absent one is every option, which plans nothing). Built on press, so
  // the legs with their arrival days are worked out only when asked for.
  // A GPX is written from the full-resolution track when the phone has it (or
  // gets it within a few seconds); from the thinned one otherwise, and then the
  // card says what that track is made of.
  const exportPlan = async (kind: PlanExportKind): Promise<string | null> => {
    const exportTrail =
      kind === 'gpx'
        ? await planExportTrail(trailId, baseTrail, trail, direction, plan, dataVersion)
        : { trail, fullResolution: true, reason: null };
    const chosen = displayPlan.resupplyStops ?? prefs.resupplyStops;
    const resupply = chosen
      ? computeResupplyPlan(
          trail,
          sectionConfig,
          {
            dailyHours: prefs.dailyHours,
            baseKmh,
            longCarryDays: prefs.longCarryDays,
            foodGramsPerDay: prefs.foodGramsPerDay,
            resupplyStops: chosen,
            zeroDays: displayPlan.resupplyZeroDays,
            days: plannedDays,
          },
          extras.resupplyGroups,
        )
      : null;
    await sharePlanExport(kind, {
      plan: { ...displayPlan, name: displayPlan.name || trail.config.name },
      trail: exportTrail.trail as unknown as PlanExportTrail,
      days: plannedDays,
      unplanned,
      resupplyStops: resupply?.stops ?? [],
      resupplyLegs: resupply?.legs ?? [],
      formatDistance: (km) => formatDistance(km, units),
      formatElevation: (m) => formatElevation(m, units),
    });
    if (exportTrail.fullResolution) return null;
    const range = [...plannedDays, ...(unplanned ? [unplanned] : [])];
    return thinTrackNote(
      trailId,
      trail,
      range.length > 0 ? range[0].startKm : 0,
      range.length > 0 ? range[range.length - 1].endKm : trail.track.totalDistance,
      (km) => formatDistance(km, units),
      dataVersion,
      // Why this export fell back, not what the phone says once the sheet closes.
      exportTrail.reason,
    );
  };

  const [showAllWaypoints, setShowAllWaypoints] = useState(false);
  const allCandidates = useMemo(
    () => stopCandidates(trail, planDirection, { all: true }),
    [trail, planDirection],
  );
  const overnight = useMemo(() => stopCandidates(trail, planDirection), [trail, planDirection]);
  // The plan's own stops are listed whatever they are, and a place unticked
  // here stays for the visit, so its row does not go from under the finger.
  const [listed, setListed] = useState<{ planId: string; keys: ReadonlySet<string> }>({
    planId: '',
    keys: new Set(),
  });
  const kept = listed.planId === displayPlan.id ? listed.keys : NO_KEYS;
  const stopKeys = useMemo(
    () => stopRowKeys(allCandidates, displayPlan, kept),
    [allCandidates, displayPlan, kept],
  );
  // Adjusted during render: an effect would drop the row for one frame.
  if (stopKeys !== kept) setListed({ planId: displayPlan.id, keys: stopKeys });
  const candidates = useMemo(
    () => (showAllWaypoints ? allCandidates : withStopRows(overnight, allCandidates, stopKeys)),
    [showAllWaypoints, allCandidates, overnight, stopKeys],
  );

  // Each row's day so far: from the stop before it, resetting at every stop.
  const legs = useMemo(
    () =>
      stopLegs(candidates, displayPlan, {
        direction: planDirection,
        totalDistance: trail.track.totalDistance,
        sectionStartKm: sectionConfig.startKm,
        points: trail.track.points,
        breakStarts: routeBreakStarts(trail.track.breaks, 'points'),
        waypoints: trail.waypoints,
      }),
    [candidates, displayPlan, planDirection, trail, sectionConfig.startKm],
  );

  // Naismith's climbing term is silently zero for a trail with no profile, so
  // the day splits look the same as a properly-derived plan while being
  // optimistic on anything steep. Say so rather than let the number pass for
  // more than it is. (An imported GPX can be given a profile from the import
  // screen's "Fetch elevation".)
  const distanceOnly = !trailElevationIsUsable(trail);

  // The editors below are stable across renders that change none of what they
  // close over — a GPS fix re-renders this screen, and the Stops rows are
  // memoised on them (`StopsSection`).
  const trailName = trail.config.name;
  const planDefaults = useMemo(
    () => ({ name: trailName, direction: planDirection }),
    [trailName, planDirection],
  );
  const switcherPlans = useMemo(
    () =>
      sortPlans(storedPlans ?? [], trailName).map((p) => ({
        id: p.id,
        label: planLabel(p, trailName),
      })),
    [storedPlans, trailName],
  );
  // Every editor works in route km; the stored document is converted for it
  // and back, from the document the store hands over when the edit runs.
  const edit = useCallback(
    (fn: (p: PlanDocument) => PlanDocument) => {
      void applyEdit(
        trailId,
        (p) => editPlanOnRoute(p, plannableTrail(baseTrail), fn),
        planDefaults,
      );
    },
    [applyEdit, trailId, baseTrail, planDefaults],
  );
  // What changes the plan shown first saves text still being typed (the plan's
  // name, a stop's note) to the plan it was typed in: the store runs a trail's
  // writes in order, so the edit lands before the change. The settings fields
  // then start again from the new plan (not keyed on its id: a first edit mints
  // a plan, and must not take the field away mid-word).
  const [planChanges, setPlanChanges] = useState(0);
  const changePlan = async (change: () => Promise<unknown>) => {
    flushDraftFields();
    await change();
    setPlanChanges((n) => n + 1);
  };
  // The edits that can take a stop out, with its nights, note and booking, go
  // through here so they can be taken back (`plan-undo.ts`).
  const [lastUndo, setLastUndo] = useState<PlanUndo | null>(null);
  const undo = canUndo(plan, lastUndo) ? lastUndo : null;
  const editWithUndo = useCallback(
    async (fn: (stored: PlanDocument) => PlanDocument, opts?: { ifHeld?: boolean }) => {
      const next = await applyUndoable((e) => applyEdit(trailId, e, planDefaults), fn, opts);
      if (next !== undefined) setLastUndo(next);
    },
    [applyEdit, trailId, planDefaults, setLastUndo],
  );
  const setAlternate = useCallback(
    (name: string, take: boolean) =>
      void editWithUndo((p) => setPlanAlternate(p, plannableTrail(baseTrail), name, take)),
    [editWithUndo, baseTrail],
  );
  const totalKm = trail.track.totalDistance;
  const onToggleStop = useCallback(
    (c: StopCandidate) =>
      void editWithUndo(
        (stored) =>
          editPlanOnRoute(stored, plannableTrail(baseTrail), (p) =>
            toggleStop(p, toggleTargetOf(c), { totalKm }),
          ),
        { ifHeld: true },
      ),
    [editWithUndo, baseTrail, totalKm],
  );
  const onStopNights = useCallback(
    (c: StopCandidate, nights: number) => edit((p) => setNights(p, stopKeyOf(c), nights)),
    [edit],
  );
  const onStopNote = useCallback(
    (c: StopCandidate, note: string) => edit((p) => setStopNote(p, stopKeyOf(c), note)),
    [edit],
  );
  const onStopBooked = useCallback(
    (c: StopCandidate, booked: boolean) => edit((p) => setStopBooked(p, stopKeyOf(c), booked)),
    [edit],
  );
  const alternates = useMemo(
    () => alternateMarkers(plannableTrail(baseTrail), route, planDirection),
    [baseTrail, route, planDirection],
  );

  // --- Next days -----------------------------------------------------------
  const suggestPrefs = prefs.suggest ?? defaultSuggestPrefs(prefs.dailyHours, baseKmh);
  const [preferLastStop, setPreferLastStop] = useState(false);
  const start = suggestionStart(
    displayPlan,
    sectionConfig,
    trail.track.totalDistance,
    currentKm,
    preferLastStop,
  );
  const criteria = suggestionCriteria(suggestPrefs, prefs.dailyHours);
  // A result belongs to the inputs it was searched with; any change hides it
  // rather than showing plans that no longer answer the question on screen.
  // The hiker's own km is not one of them: every GPS fix moves it a little, and
  // the options would go while they were being read. The card says where the
  // search started instead.
  const searchKey = JSON.stringify([
    suggestPrefs,
    criteria,
    start.kind,
    start.kind === 'here' ? null : start.km,
    baseKmh,
    sectionConfig.startKm,
    sectionConfig.endKm,
    planDirection,
  ]);
  const [search, setSearch] = useState<{
    key: string;
    start: SuggestStart;
    result: SuggestDaysResult<SearchCandidate>;
  } | null>(null);
  const shownSearch = search?.key === searchKey ? search : undefined;
  const runSuggest = () => {
    if (!criteria || !isSearchable(criteria)) return;
    setSearch({
      key: searchKey,
      start,
      result: suggestNextDays(trail, {
        start,
        section: sectionConfig,
        prefs: suggestPrefs,
        criteria,
        baseKmh,
        direction: planDirection,
      }),
    });
  };
  const applyChosen = (chosen: SuggestedPlan<SearchCandidate>) => {
    if (!search) return;
    // From where the search ran, which is where the chosen days start.
    const startKm = search.start.km;
    void editWithUndo((stored) =>
      editPlanOnRoute(stored, plannableTrail(baseTrail), (p) =>
        applySuggestion(p, startKm, chosen, totalKm),
      ),
    );
    setSearch(null);
  };

  // --- Scroll to "You are here" ----------------------------------------------
  // Once per visit, on the first layout of the divider with an on-trail fix:
  // a plan is read from where you are, not from the trail start.
  // The content lives in its own View (not `contentContainerStyle`) so the
  // divider can be measured against something with a ref.
  const scrollRef = useRef<ScrollViewInstance>(null);
  const contentRef = useRef<HostInstance>(null);
  const scrolledToHere = useRef(false);
  const onHereLayout = useCallback((marker: HostInstance) => {
    const inner = contentRef.current;
    if (scrolledToHere.current || !inner) return;
    marker.measureLayout(
      inner,
      (_x, y) => {
        scrolledToHere.current = true;
        scrollRef.current?.scrollTo({ y: Math.max(0, y - 120), animated: true });
      },
      () => {},
    );
  }, []);

  return (
    <View style={styles.root}>
      <KeyboardAwareScrollView
        ref={scrollRef}
        style={[styles.root, { backgroundColor: colors.background }]}
      >
        <View ref={contentRef} style={styles.content}>
          <Stack.Screen
            options={{
              ...headerRightOptions(
                <HeaderActions>
                  <HeaderIconButton
                    name="cog"
                    accessibilityLabel="Plan settings"
                    onPress={() => setSettingsOpen(true)}
                  />
                </HeaderActions>,
              ),
            }}
          />

          <PlanSettingsSummary
            name={displayPlan.name || trail.config.name}
            startDate={displayPlan.startDate}
            startZeroDays={startZeroDaysOf(displayPlan)}
            pace={prefs.pace}
            dailyHours={prefs.dailyHours}
            sectionLabel={sectionLabel}
            directionLabel={directionLabel}
            onPress={() => setSettingsOpen(true)}
          />

          {/* The way into the resupply planner, with its headline in one line. */}
          <ResupplyEntryRow
            summary={resupplyEntryText(resupplyEntrySummary, {
              hasOptions: extras.resupplyGroups.length > 0,
              undecided: undecidedCount(
                extras.resupplyGroups,
                resupplyStops,
                validSection ? sectionConfig : null,
              ),
              wholeTrail: !validSection,
            })}
            onPress={() =>
              router.push({
                pathname: '/guide/[trailId]/resupply',
                params: validSection
                  ? {
                      trailId,
                      startKm: String(sectionConfig.startKm),
                      endKm: String(sectionConfig.endKm),
                      startName: sectionConfig.startName,
                      endName: sectionConfig.endName,
                    }
                  : { trailId },
              })
            }
          />

          {notice !== null && (
            <Text style={[styles.notice, { color: colors.danger }]} accessibilityRole="alert">
              {notice}
            </Text>
          )}

          <StopIssuesCard
            notice={stopIssuesNotice(stopIssues)}
            rows={stopIssueList}
            onRemove={(row) => void editWithUndo((p) => removeStoredStop(p, row.issue.stop))}
          />

          <PlanSettingsSheet visible={settingsOpen} onClose={() => setSettingsOpen(false)}>
            <PlanSwitcherCard
              plans={switcherPlans}
              activeId={plan?.id ?? null}
              canAdd={canAddPlan(storedPlans?.length ?? 0)}
              localOnly={!isServerKnown(trailId)}
              onSwitch={(id) => void changePlan(() => switchPlan(trailId, id))}
              onNew={() => void changePlan(() => createPlan(trailId, planDefaults))}
              onDuplicate={() => void changePlan(() => duplicateStoredPlan(trailId, trailName))}
              onDelete={() => {
                if (plan) void changePlan(() => deleteStoredPlan(trailId, plan.id));
              }}
            />
            <PlanHeaderCard
              key={planChanges}
              name={displayPlan.name}
              namePlaceholder={trail.config.name}
              startDate={displayPlan.startDate}
              directionLabel={directionLabel}
              onName={(name) => edit((p) => setPlanName(p, name))}
              onStartDate={(iso) => edit((p) => setStartDate(p, iso))}
              startZeroDays={startZeroDaysOf(displayPlan)}
              onStartZeroDays={(direction) => edit(startZeroDaysStepEditor(direction))}
            />
            <PlanInputsCard
              options={options}
              startIdx={startIdx}
              endIdx={endIdx}
              dailyHours={prefs.dailyHours}
              pace={prefs.pace}
              units={units}
              onStartIdx={setStartIdx}
              onEndIdx={setEndIdx}
              onDailyHours={(h) => setDailyHours(trailId, h)}
              onPace={(p) => setPace(trailId, p)}
              onResetSection={resetSection}
            />
            <PlanThresholdsCard
              dryStretchKm={prefs.dryStretchKm}
              foodGramsPerDay={prefs.foodGramsPerDay}
              longCarryDays={prefs.longCarryDays}
              units={units}
              onChange={(key, value) => setThreshold(trailId, key, value)}
            />
          </PlanSettingsSheet>

          {!validSection ? (
            <View
              style={[
                styles.guard,
                { backgroundColor: colors.surface, borderColor: colors.border },
              ]}
            >
              <Text style={[styles.guardText, { color: colors.textSecondary }]}>
                Choose a start before the end to build a plan.
              </Text>
            </View>
          ) : (
            <>
              <View
                style={[
                  styles.summary,
                  { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
                ]}
              >
                <SummaryStat label="Days" value={String(plannedDays.length)} />
                <SummaryStat label="Planned" value={formatDistance(plannedKm, units)} />
                <SummaryStat label="Avg/day" value={formatDistance(effectiveDailyKm, units)} />
                <SummaryStat
                  label="Not planned"
                  value={formatDistance(unplanned ? unplanned.distanceKm : 0, units)}
                />
              </View>

              <NextDaysCard
                prefs={suggestPrefs}
                onPrefs={(next) => setSuggestPrefs(trailId, next)}
                start={start}
                hasFix={currentKm !== null}
                hasLastStop={
                  suggestionStart(displayPlan, sectionConfig, trail.track.totalDistance, null, true)
                    .kind === 'stop'
                }
                onUseLocation={position.isTracking ? undefined : () => void position.start()}
                preferLastStop={preferLastStop}
                onPreferLastStop={setPreferLastStop}
                dailyHours={prefs.dailyHours}
                units={units}
                result={shownSearch?.result}
                resultStart={shownSearch?.start}
                blocked={
                  criteria === null
                    ? 'Switch on at least one range to suggest plans.'
                    : !isSearchable(criteria)
                      ? 'Give at least one range a maximum.'
                      : null
                }
                onSuggest={runSuggest}
                onApply={applyChosen}
                expanded={nextDaysOpen}
                onExpandedChange={setNextDaysOpen}
              />

              <Section
                title="Day splits"
                subtitle={
                  distanceOnly
                    ? "Distance-only estimate — no elevation data, so climbing time isn't included."
                    : undefined
                }
              >
                <PoiFilterChips pois={planPois} />
                <DaySplitList
                  days={plannedDays}
                  unplanned={unplanned}
                  startZeroDays={startZeroDaysOf(displayPlan)}
                  units={units}
                  // A trail never enriched with POIs says nothing, rather than
                  // implying OSM found nothing along every day.
                  pois={trail.pois === undefined ? undefined : visiblePois}
                  endWarning={endWarning}
                  endStop={(km) => stopAtActiveKm(displayPlan, km, planDirection, totalKm)}
                  onDayPress={(day) =>
                    router.push({
                      pathname: '/guide/[trailId]/day',
                      params: { trailId, ...dayRouteParams(day, sectionConfig) },
                    })
                  }
                />
              </Section>

              <Section
                title="Stops"
                subtitle="Tap a place to make it a stop. Tap it again to take it out."
              >
                <StopsSection
                  candidates={candidates}
                  plan={plan ? displayPlan : undefined}
                  alternates={alternates}
                  onAlternate={setAlternate}
                  pois={trail.pois}
                  units={units}
                  legs={legs}
                  offTrailM={offTrailById}
                  showClimb={!distanceOnly}
                  showAll={showAllWaypoints}
                  onShowAll={setShowAllWaypoints}
                  onToggle={onToggleStop}
                  onNights={onStopNights}
                  onNote={onStopNote}
                  onBooked={onStopBooked}
                  currentKm={currentKm}
                  onHereLayout={onHereLayout}
                  onShowOnMap={showOnMap}
                />
              </Section>

              <Section title="Water carries">
                <WaterCarryCard
                  carries={extras.topWaterCarries}
                  hasData={extras.water.hasWaterData}
                  dryStretchKm={prefs.dryStretchKm}
                  units={units}
                />
              </Section>

              <Section title="Export">
                <PlanExportCard
                  canExportCalendar={canExportIcs({ plan: displayPlan, days: plannedDays })}
                  onExport={exportPlan}
                  onForWatch={() =>
                    router.push({
                      pathname: '/guide/[trailId]/watch-export',
                      params: { trailId, ...watchExportRouteParams(sectionConfig) },
                    })
                  }
                />
              </Section>
            </>
          )}
        </View>
      </KeyboardAwareScrollView>
      {undo && (
        <PlanUndoBar
          text={undo.text}
          onUndo={() => {
            void applyEdit(trailId, undoEditor(undo), planDefaults);
            setLastUndo(null);
          }}
          onDismiss={() => setLastUndo(null)}
        />
      )}
    </View>
  );
}

/**
 * The one line under the header card when something did not land.
 *
 * A refused edit comes first: it is the tap the hiker just made, and it did not
 * change the plan at all. A failed write did — locally — so it is reported as
 * what it is, a copy the server has not got.
 */
function planNotice(
  editError: string | null,
  syncError: string | null,
  authError = false,
): string | null {
  if (editError) return `Not saved: ${editError}`;
  if (syncError) return `Not synced: ${syncError}`;
  // The server refused this device's token and the one automatic
  // re-registration did not clear it: nothing queued will reach it.
  if (authError) return 'Not synced: the server no longer recognises this device';
  return null;
}

function Section({
  title,
  subtitle,
  children,
}: {
  title: string;
  /** One line of caveat under the heading, e.g. what the numbers can't account for. */
  subtitle?: string;
  children: React.ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>{title}</Text>
      </View>
      {subtitle !== undefined && (
        <Text style={[styles.sectionSubtitle, { color: colors.textSecondary }]}>{subtitle}</Text>
      )}
      {children}
    </View>
  );
}

function SummaryStat({ label, value }: { label: string; value: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.summaryStat}>
      <Text style={[styles.summaryValue, { color: colors.textPrimary }]}>{value}</Text>
      <Text style={[styles.summaryLabel, { color: colors.textSecondary }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.xl },

  // Pulled up against the card it belongs to, the way a section's caveat is.
  notice: { ...typography.bodySmall, marginTop: -spacing.md },

  guard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    padding: spacing.lg,
  },
  guardText: { ...typography.bodySmall, textAlign: 'center' },

  summary: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.lg,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  summaryStat: { alignItems: 'center', gap: spacing.xs, flex: 1 },
  summaryValue: { ...typography.titleSmall, fontVariant: ['tabular-nums'] },
  summaryLabel: { ...typography.caption },

  section: { gap: spacing.md },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionTitle: { ...typography.titleLarge },
  // Negative top margin pulls the caveat up against its heading, so the section
  // gap still reads as separating the heading block from the content.
  sectionSubtitle: { ...typography.bodySmall, marginTop: -spacing.xs },
});
