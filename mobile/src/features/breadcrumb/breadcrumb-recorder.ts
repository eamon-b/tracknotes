/**
 * The breadcrumb recorder: decides when the app is armed, takes fixes from the
 * foreground watch and (when the hiker allowed it) the background updates,
 * and writes the thinned track to SQLite.
 *
 * "Armed" is the one condition under which the app uses location in the
 * background, and it is exactly:
 *  1. a recording is running (started by "Record from here", or by one of the
 *     two automatic triggers below), until it stops; or
 *  2. the hiker turned on "Record when I leave the trail" FOR THIS TRAIL, and
 *     its guide has their location on: the app watches for the trigger; or
 *  3. the hiker turned on "Record in marked off-track sections" FOR THIS
 *     TRAIL, the trail marks such sections, and its guide has location on.
 * The triggers are off on every trail until the hiker turns them on for that
 * trail (`autoRecordByTrail`); on any other trail nothing is armed and nothing
 * runs in the background. Anything else disarms it, and disarming stops the background updates. While
 * armed but not recording (2 and 3), fixes only pass through a short in-memory
 * ring buffer; nothing is written until a trigger fires, and then the
 * recording begins at the buffered point where the hiker left the trail.
 *
 * A recording ends when the hiker taps Stop or at their auto-stop. If the app
 * is closed while it records, the background updates stop with it
 * (`killServiceOnDestroy`, and the task stops itself when nothing is armed),
 * and the next launch closes the track at its last point.
 *
 * The recorder snaps fixes itself against the guide's NOBO track (the trail
 * before the direction is applied), so its km are on the same scale as a
 * stored plan and as `offTrackSections`.
 */

import { AppState } from 'react-native';
import { create } from 'zustand';
import { snapToTrail, type SnapPoint } from '@lib/position-on-trail';
import { getDatabase } from '../../db/database';
import * as repo from '../../db/breadcrumbs-repo';
import {
  getBackgroundPermissionStatus,
  isBackgroundLocationRunning,
  setBackgroundLocationHandler,
  startBackgroundLocation,
  stopBackgroundLocation,
  type BackgroundNotice,
} from '../../services/background-location';
import {
  onTrackingProfileChange,
  startLocationTracking,
  stopLocationTracking,
  type LocationUpdate,
} from '../../services/location-service';
import { autoRecordFor, useBreadcrumbSettingsStore } from '../../state/breadcrumb-settings-store';
import {
  autoTriggerFor,
  FixRingBuffer,
  initialAutoStopState,
  leadInFixes,
  pathLengthM,
  stepAutoStop,
  thinFixes,
  type AutoStop,
  type AutoStopState,
  type BreadcrumbFix,
  type OffTrackSection,
  type RecordingTrigger,
  type SnappedBreadcrumbFix,
} from './breadcrumb-logic';
import { onOffRouteFix } from './off-route-alert';

/** The guide the hiker has open, as the recorder needs it. */
export interface BreadcrumbGuide {
  trailId: string;
  trailName: string;
  /** The NOBO track (`baseTrail.track.points`). */
  points: readonly SnapPoint[];
  breakStarts?: ReadonlySet<number>;
  sections: readonly OffTrackSection[];
  /** Whether the guide has the hiker's location on. */
  gpsOn: boolean;
}

export interface ActiveRecording {
  trackId: string;
  trailId: string | null;
  trigger: RecordingTrigger;
  autoStop: AutoStop;
  /** The at-km stop as the hiker typed it (their direction), for display. */
  autoStopDisplayKm: number | null;
  startedAt: number;
  pointCount: number;
  distanceM: number;
}

/**
 * Whether background updates run while armed. `starting` is the moment
 * between arming and knowing: the permission check and the service start, so
 * the banner claims neither mode until it knows.
 */
export type BackgroundMode = 'on' | 'starting' | 'foreground-only' | 'off';

export interface BreadcrumbStatus {
  armed: boolean;
  /** Armed for an automatic trigger with nothing recording yet. */
  watching: { trailId: string; offTrail: boolean; offTrackSections: boolean } | null;
  recording: ActiveRecording | null;
  background: BackgroundMode;
  /** The live recording's kept points as [lat, lon], for the map. */
  livePath: readonly (readonly [number, number])[];
  /** The last failure worth telling the hiker about, or null. */
  error: string | null;
}

const INITIAL_STATUS: BreadcrumbStatus = {
  armed: false,
  watching: null,
  recording: null,
  background: 'off',
  livePath: [],
  error: null,
};

/** What the UI reads. Written only by this module. */
export const useBreadcrumbStore = create<BreadcrumbStatus>(() => INITIAL_STATUS);

function patch(next: Partial<BreadcrumbStatus>): void {
  useBreadcrumbStore.setState(next);
}

// ---------------------------------------------------------------------------
// Module state
// ---------------------------------------------------------------------------

let guide: BreadcrumbGuide | null = null;
/** The guide a running recording was started on (kept after the guide closes). */
let recordingGuide: BreadcrumbGuide | null = null;
const buffer = new FixRingBuffer();
let lastTimestamp = 0;
let hintIndex: number | undefined;
let lastKept: BreadcrumbFix | null = null;
let autoStopState: AutoStopState = initialAutoStopState();
let foregroundSubscribed = false;
/**
 * The notice the Android notification actually shows. A restart from the
 * background cannot change it (expo-location only rebuilds the notification
 * with the app on screen), so this is only updated from the foreground, and a
 * stale one is put right when the app comes back (`onAppStateChange`).
 */
let noticeShown: string | null = null;
let profileUnsub: (() => void) | null = null;
let appStateSub: { remove: () => void } | null = null;

/** Every state change runs through this chain, one at a time. */
let chain: Promise<void> = Promise.resolve();
function enqueue(fn: () => Promise<void>): Promise<void> {
  const run = chain.then(fn);
  chain = run.catch((e: unknown) => {
    patch({ error: e instanceof Error ? e.message : String(e) });
  });
  return run;
}

function settings() {
  return useBreadcrumbSettingsStore.getState();
}

function appActive(): boolean {
  return AppState.currentState === 'active';
}

// ---------------------------------------------------------------------------
// Arming
// ---------------------------------------------------------------------------

/** The automatic triggers the open guide can arm, or null for none. */
function watchableTriggers(): BreadcrumbStatus['watching'] {
  if (!guide || !guide.gpsOn) return null;
  // Only the triggers the hiker turned on for THIS trail.
  const on = autoRecordFor(settings(), guide.trailId);
  const offTrail = on.offTrail;
  const offTrackSections = on.offTrackSections && guide.sections.length > 0;
  return offTrail || offTrackSections
    ? { trailId: guide.trailId, offTrail, offTrackSections }
    : null;
}

/**
 * What the Android notification says. It depends only on what the hiker set
 * with the app open (the guide, its triggers), never on whether a recording is
 * running: an automatic recording starts and stops with the phone locked,
 * where the notification text cannot be changed, so a text that named the
 * state would go stale exactly when the hiker cannot see the app.
 */
function noticeFor(): BackgroundNotice {
  const triggers = watchableTriggers();
  if (!triggers) {
    return {
      title: 'Recording your breadcrumb track',
      body: 'Tracknotes is recording where you walk, on this phone only. To stop, open Tracknotes and tap Stop on the Recording banner.',
    };
  }
  const what =
    triggers.offTrail && triggers.offTrackSections
      ? 'leave the trail or enter a marked off-track section'
      : triggers.offTrackSections
        ? 'enter a marked off-track section'
        : 'leave the trail';
  return {
    title: 'Breadcrumb auto-record is on',
    body: `Tracknotes records a breadcrumb, on this phone only, when you ${what} on ${guide?.trailName ?? 'this trail'}, and while you record one yourself. To stop, open Tracknotes: tap Stop on the Recording banner, or turn auto-record off for this trail.`,
  };
}

// A failure is already on the status (`enqueue`); nothing awaits these.
const ignore = () => undefined;

const foregroundCallback = (update: LocationUpdate) => {
  enqueue(() => processFix(update)).catch(ignore);
};

const backgroundCallback = (updates: LocationUpdate[]) => {
  for (const u of updates) enqueue(() => processFix(u)).catch(ignore);
};

async function arm(): Promise<void> {
  setBackgroundLocationHandler(backgroundCallback);
  if (!appStateSub && typeof AppState.addEventListener === 'function') {
    appStateSub = AppState.addEventListener('change', onAppStateChange);
  }
  if (!foregroundSubscribed) {
    foregroundSubscribed = true;
    try {
      await startLocationTracking(foregroundCallback);
    } catch (e) {
      foregroundSubscribed = false;
      throw e;
    }
  }
  await startBackgroundIfAllowed();
}

/** Start the background updates if the hiker allowed them; else say so. */
async function startBackgroundIfAllowed(): Promise<void> {
  const permission = await getBackgroundPermissionStatus().catch(() => 'denied' as const);
  if (permission === 'granted') {
    await refreshBackground(true);
    if (!profileUnsub) {
      profileUnsub = onTrackingProfileChange(() => {
        enqueue(() => refreshBackground(true)).catch(ignore);
      });
    }
  } else {
    patch({ background: 'foreground-only' });
  }
}

/**
 * Back on screen while armed: put a notification text right that changed
 * while the phone was locked, and pick up background location the hiker has
 * just allowed in the phone's settings.
 */
function onAppStateChange(state: string): void {
  if (state !== 'active') return;
  enqueue(async () => {
    const { armed, background } = useBreadcrumbStore.getState();
    if (!armed) return;
    if (background === 'on') await refreshBackground();
    else if (background === 'foreground-only') await startBackgroundIfAllowed();
  }).catch(ignore);
}

/** Start the background updates, or restart them when the notice changed. */
async function refreshBackground(force = false): Promise<void> {
  const notice = noticeFor();
  const key = `${notice.title}|${notice.body}`;
  if (!force && key === noticeShown) return;
  try {
    await startBackgroundLocation(notice);
    // Off screen the restart keeps whatever text was showing.
    if (appActive()) noticeShown = key;
    patch({ background: 'on' });
  } catch (e) {
    noticeShown = null;
    patch({
      background: 'foreground-only',
      error: e instanceof Error ? e.message : 'Background location could not start',
    });
  }
}

async function disarm(): Promise<void> {
  setBackgroundLocationHandler(null);
  profileUnsub?.();
  profileUnsub = null;
  appStateSub?.remove();
  appStateSub = null;
  noticeShown = null;
  await stopBackgroundLocation().catch(() => undefined);
  if (foregroundSubscribed) {
    foregroundSubscribed = false;
    await stopLocationTracking(foregroundCallback);
  }
  buffer.clear();
  hintIndex = undefined;
  patch({ armed: false, watching: null, background: 'off' });
}

/** Bring the armed state in line with the recording, the guide and the settings. */
async function reconcile(): Promise<void> {
  const { recording, armed } = useBreadcrumbStore.getState();
  const watching = recording ? null : watchableTriggers();
  const shouldArm = recording != null || watching != null;
  patch({ watching });
  if (shouldArm && !armed) {
    patch({ armed: true, background: 'starting' });
    try {
      await arm();
    } catch (e) {
      await disarm();
      throw e;
    }
  } else if (!shouldArm && armed) {
    await disarm();
  } else if (shouldArm && useBreadcrumbStore.getState().background === 'on') {
    await refreshBackground();
  }
}

// ---------------------------------------------------------------------------
// Fixes
// ---------------------------------------------------------------------------

function activeGuide(): BreadcrumbGuide | null {
  return useBreadcrumbStore.getState().recording ? (recordingGuide ?? guide) : guide;
}

function snap(update: LocationUpdate): SnappedBreadcrumbFix {
  const base: BreadcrumbFix = {
    lat: update.latitude,
    lon: update.longitude,
    ele: update.altitude,
    accuracy: update.accuracy,
    timestamp: update.timestamp,
  };
  const g = activeGuide();
  if (!g || g.points.length === 0) return { ...base, km: null, offTrailM: null };
  const s = snapToTrail(base.lat, base.lon, g.points, hintIndex, g.breakStarts);
  if (s) hintIndex = s.index;
  return { ...base, km: s?.currentKm ?? null, offTrailM: s?.offTrailMeters ?? null };
}

async function processFix(update: LocationUpdate): Promise<void> {
  if (!useBreadcrumbStore.getState().armed) return;
  // The foreground watch and the background task both deliver while the app
  // is open: take each fix once, in order.
  if (update.timestamp <= lastTimestamp) return;
  lastTimestamp = update.timestamp;

  const fix = snap(update);
  buffer.push(fix);

  const { recording } = useBreadcrumbStore.getState();
  onOffRouteFix({
    offTrailM: fix.offTrailM,
    thresholdM: settings().offRouteAlertM,
    appActive: appActive(),
    recordingActive: recording != null,
  });

  if (recording) {
    await writeFixes([fix]);
    const g = activeGuide();
    const step = stepAutoStop(
      recording.autoStop,
      recording.trigger,
      autoStopState,
      fix,
      g?.sections ?? [],
    );
    autoStopState = step.state;
    if (step.stop) await stopNow();
    return;
  }

  const g = guide;
  if (!g) return;
  const watching = useBreadcrumbStore.getState().watching;
  if (!watching) return;
  const trigger = autoTriggerFor(fix, watching, g.sections);
  if (!trigger) return;
  await beginRecording(
    trigger,
    { kind: 'back-on-trail', minutes: settings().backOnTrailMinutes },
    null,
    leadInFixes(buffer, trigger, g.sections),
  );
}

async function writeFixes(fixes: readonly SnappedBreadcrumbFix[]): Promise<void> {
  const recording = useBreadcrumbStore.getState().recording;
  if (!recording) return;
  const kept = thinFixes(fixes, lastKept);
  if (kept.length === 0) return;
  const db = await getDatabase();
  await repo.appendPoints(
    db,
    recording.trackId,
    kept.map((f) => ({
      lat: f.lat,
      lon: f.lon,
      ele: f.ele,
      accuracy: f.accuracy,
      timeMs: f.timestamp,
    })),
  );
  const step = pathLengthM(lastKept ? [lastKept, ...kept] : kept);
  lastKept = kept[kept.length - 1];
  const now = useBreadcrumbStore.getState();
  if (!now.recording || now.recording.trackId !== recording.trackId) return;
  patch({
    recording: {
      ...now.recording,
      pointCount: now.recording.pointCount + kept.length,
      distanceM: now.recording.distanceM + step,
    },
    livePath: [...now.livePath, ...kept.map((f) => [f.lat, f.lon] as const)],
  });
}

function trackName(trigger: RecordingTrigger, startedAt: number, trailName: string | null): string {
  const when = new Date(startedAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`;
  const time = `${pad(when.getHours())}:${pad(when.getMinutes())}`;
  const how =
    trigger === 'manual'
      ? 'Breadcrumb'
      : trigger === 'off-trail'
        ? 'Off trail'
        : 'Off-track section';
  return `${how}${trailName ? ` · ${trailName}` : ''} · ${date} ${time}`;
}

async function beginRecording(
  trigger: RecordingTrigger,
  autoStop: AutoStop,
  autoStopDisplayKm: number | null,
  leadIn: readonly SnappedBreadcrumbFix[],
): Promise<void> {
  if (useBreadcrumbStore.getState().recording) return;
  const g = guide;
  const startedAt = leadIn[0]?.timestamp ?? Date.now();
  const db = await getDatabase();
  const track = await repo.createTrack(db, {
    trailId: g?.trailId ?? null,
    trailName: g?.trailName ?? null,
    name: trackName(trigger, startedAt, g?.trailName ?? null),
    trigger,
    startedAt: new Date(startedAt).toISOString(),
  });
  recordingGuide = g;
  lastKept = null;
  autoStopState = initialAutoStopState();
  for (const f of leadIn) {
    autoStopState = stepAutoStop(autoStop, trigger, autoStopState, f, g?.sections ?? []).state;
  }
  patch({
    recording: {
      trackId: track.id,
      trailId: track.trailId,
      trigger,
      autoStop,
      autoStopDisplayKm,
      startedAt,
      pointCount: 0,
      distanceM: 0,
    },
    livePath: [],
    error: null,
  });
  await writeFixes(leadIn);
  await reconcile();
}

async function stopNow(): Promise<void> {
  const { recording } = useBreadcrumbStore.getState();
  if (!recording) return;
  const db = await getDatabase();
  await repo.finishTrack(
    db,
    recording.trackId,
    new Date(lastKept?.timestamp ?? Date.now()).toISOString(),
  );
  recordingGuide = null;
  lastKept = null;
  autoStopState = initialAutoStopState();
  // What led up to this recording must not seed the next automatic one.
  buffer.clear();
  patch({ recording: null, livePath: [] });
  await reconcile();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** How recent the last fix must be to start a manual recording from it. */
const MANUAL_START_FIX_MAX_AGE_MS = 2 * 60 * 1000;

/**
 * Tell the recorder which guide is open (null when it closes). Arms or
 * disarms the automatic triggers; a running recording carries on either way.
 */
export function setBreadcrumbGuide(next: BreadcrumbGuide | null): Promise<void> {
  return enqueue(async () => {
    if (guide && next && guide.trailId !== next.trailId) {
      buffer.clear();
      hintIndex = undefined;
    }
    guide = next;
    await reconcile();
  });
}

/** Re-read the settings (an automatic trigger switched on or off). */
export function refreshBreadcrumbArming(): Promise<void> {
  return enqueue(reconcile);
}

/**
 * "Record from here": start a manual recording on the open guide, beginning
 * with the latest fix when there is a recent one.
 */
export function startManualRecording(
  autoStop: AutoStop,
  autoStopDisplayKm: number | null = null,
): Promise<void> {
  return enqueue(async () => {
    const items = buffer.toArray();
    const latest = items[items.length - 1];
    const leadIn =
      latest && Date.now() - latest.timestamp <= MANUAL_START_FIX_MAX_AGE_MS ? [latest] : [];
    await beginRecording('manual', autoStop, autoStopDisplayKm, leadIn);
  });
}

/** Stop the running recording (the Stop button). */
export function stopRecording(): Promise<void> {
  return enqueue(stopNow);
}

/**
 * On launch: nothing is armed in a fresh JS context, so make sure no
 * background updates are left running, and close any track the last session
 * was recording when the app was closed.
 */
export function restoreBreadcrumbsOnLaunch(): Promise<void> {
  return enqueue(async () => {
    if (useBreadcrumbStore.getState().armed) return;
    if (await isBackgroundLocationRunning()) await stopBackgroundLocation().catch(() => undefined);
    const db = await getDatabase();
    await repo.closeOpenTracks(db);
  });
}

/** Test seam: forget everything. */
export async function resetBreadcrumbRecorderForTests(): Promise<void> {
  await chain.catch(() => undefined);
  guide = null;
  recordingGuide = null;
  buffer.clear();
  lastTimestamp = 0;
  hintIndex = undefined;
  lastKept = null;
  autoStopState = initialAutoStopState();
  foregroundSubscribed = false;
  noticeShown = null;
  profileUnsub?.();
  profileUnsub = null;
  appStateSub?.remove();
  appStateSub = null;
  setBackgroundLocationHandler(null);
  chain = Promise.resolve();
  useBreadcrumbStore.setState(INITIAL_STATUS, true);
}

/** Test seam: wait for queued work. */
export function flushBreadcrumbRecorder(): Promise<void> {
  return chain.then(
    () => undefined,
    () => undefined,
  );
}
