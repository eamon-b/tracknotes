/**
 * Battery-aware GPS tracking service.
 *
 * Ported near-verbatim from the old app. Provides:
 *  - Two tracking profiles (standard 30 s / 10 m High, saver 120 s / 25 m
 *    Balanced), switched on battery level while a session runs, with
 *    30 % / 35 % hysteresis so a level hovering near the threshold can't flap.
 *  - A single shared foreground OS watch that fans out to every subscriber, so
 *    independent screens can track simultaneously without tearing each other's
 *    session down.
 *
 * This shared watch is foreground only: it pauses while the app is in the
 * background and resumes when it comes back (and keeps trying if the OS will
 * not start it, see `resumeWatch`), so even with "Always" / "Allow
 * all the time" granted it never receives a fix off screen. Background
 * location exists for one
 * purpose, an armed breadcrumb recording, and lives in its own module
 * (`background-location.ts`), which takes its cadence from the profile here
 * (`onTrackingProfileChange`) so the battery tiers apply to it too.
 *
 * Permission results are compared against string literals ('granted'/'denied')
 * rather than the `Location.PermissionStatus` enum so the module behaves
 * identically under the real SDK and the lightweight test mock.
 */

import * as Location from 'expo-location';
import * as Battery from 'expo-battery';
import { AppState, type AppStateStatus } from 'react-native';

// ---------------------------------------------------------------------------
// Tracking profiles (battery-aware tiers)
// ---------------------------------------------------------------------------

export type TrackingProfile = 'standard' | 'saver';

/** Battery fraction below which the saver profile is selected. */
export const AUTO_SAVER_BATTERY_THRESHOLD = 0.3;

/**
 * Battery fraction at/above which tracking returns from saver to standard.
 * Higher than the entry threshold so a level hovering around 30 % can't flap
 * the profile back and forth (hysteresis).
 */
export const AUTO_SAVER_EXIT_BATTERY_THRESHOLD = 0.35;

interface ProfileOptions {
  accuracy: Location.LocationAccuracy;
  timeInterval: number;
  distanceInterval: number;
}

export const TRACKING_PROFILES: Record<TrackingProfile, ProfileOptions> = {
  /** High accuracy, 30 s / 10 m cadence. */
  standard: {
    accuracy: Location.Accuracy.High,
    timeInterval: 30000,
    distanceInterval: 10,
  },
  /** Battery saver: balanced accuracy, 120 s / 25 m cadence. */
  saver: {
    accuracy: Location.Accuracy.Balanced,
    timeInterval: 120000,
    distanceInterval: 25,
  },
};

let activeProfile: TrackingProfile = 'standard';

type ProfileListener = (profile: TrackingProfile) => void;
const profileListeners = new Set<ProfileListener>();

/**
 * Be told when the battery policy switches profile (the background breadcrumb
 * updates restart at the new cadence). Returns the unsubscribe.
 */
export function onTrackingProfileChange(listener: ProfileListener): () => void {
  profileListeners.add(listener);
  return () => profileListeners.delete(listener);
}

/** The profile the current/next tracking session runs with. */
export function getActiveTrackingProfile(): TrackingProfile {
  return activeProfile;
}

export interface LocationUpdate {
  latitude: number;
  longitude: number;
  altitude: number | null;
  accuracy: number | null;
  /** Course-over-ground heading in degrees, valid while moving. */
  heading: number | null;
  /** Ground speed in m/s (gates whether `heading` can be trusted). */
  speed: number | null;
  timestamp: number;
}

export type PermissionStatus = 'granted' | 'denied' | 'undetermined';

function toPermissionStatus(status: string): PermissionStatus {
  if (status === 'granted') return 'granted';
  if (status === 'denied') return 'denied';
  return 'undetermined';
}

/** An expo-location fix in the shape every subscriber receives. */
export function toLocationUpdate(loc: Location.LocationObject): LocationUpdate {
  return {
    latitude: loc.coords.latitude,
    longitude: loc.coords.longitude,
    altitude: loc.coords.altitude,
    accuracy: loc.coords.accuracy,
    heading: loc.coords.heading,
    speed: loc.coords.speed,
    timestamp: loc.timestamp,
  };
}

// Foreground tracking fans out to all subscribers over a single OS watch.
type ForegroundLocationCallback = (update: LocationUpdate) => void;
const foregroundSubscribers = new Set<ForegroundLocationCallback>();
let subscription: Location.LocationSubscription | null = null;
let subscriptionStarting: Promise<void> | null = null;
/** The app is in the background: subscribers stay, the OS watch does not. */
let paused = false;
/** How long after a watch failed to come back before it is tried again. */
export const WATCH_RETRY_MS = 10_000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let appStateSub: { remove: () => void } | null = null;

function onAppStateChange(state: AppStateStatus): void {
  if (state === 'background') {
    paused = true;
    clearRetry();
    // An in-flight start is torn down when it lands (`startWatch`).
    subscription?.remove();
    subscription = null;
  } else if (state === 'active' && paused) {
    paused = false;
    resumeWatch();
  }
}

function clearRetry(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

/**
 * Bring the shared watch back for the subscribers it already has, trying again
 * for as long as it fails: they were told tracking started, so a watch that
 * stayed dead would leave them on the last fix with no sign of it.
 */
function resumeWatch(): void {
  clearRetry();
  if (foregroundSubscribers.size === 0 || paused || subscription || subscriptionStarting) return;
  startWatch({ ask: false }).catch(retryWatchLater);
}

function retryWatchLater(): void {
  clearRetry();
  if (foregroundSubscribers.size === 0 || paused) return;
  retryTimer = setTimeout(resumeWatch, WATCH_RETRY_MS);
}

/** Follow the app's state exactly while anyone is subscribed. */
function reconcileAppStateListener(): void {
  if (foregroundSubscribers.size > 0) {
    if (!appStateSub && typeof AppState.addEventListener === 'function') {
      appStateSub = AppState.addEventListener('change', onAppStateChange);
    }
  } else {
    appStateSub?.remove();
    appStateSub = null;
    paused = false;
    clearRetry();
  }
}

/** Request foreground location permission. */
export async function requestLocationPermission(): Promise<PermissionStatus> {
  const { status } = await Location.requestForegroundPermissionsAsync();
  return toPermissionStatus(status);
}

/** Check current permission status without prompting. */
export async function getLocationPermissionStatus(): Promise<PermissionStatus> {
  const getter = Location.getForegroundPermissionsAsync;
  if (typeof getter !== 'function') return 'undetermined';
  const { status } = await getter();
  return toPermissionStatus(status);
}

/**
 * Ask the OS for a watch. Android's "turn on location" dialog also asks for
 * Google's Location Accuracy, and fails the watch when that is declined, though
 * GPS alone would do: so with location on, a refusal is tried again without the
 * dialog.
 *
 * `ask: false` is for a restart the hiker did not ask for, which shows no
 * dialog. Android accepts such a watch while location is switched off, but it
 * can stay silent after location is back on: so it counts as failed, and the
 * caller tries again.
 */
async function openWatch(ask: boolean): Promise<Location.LocationSubscription> {
  const profile = TRACKING_PROFILES[activeProfile];
  const onFix = (location: Location.LocationObject) => {
    const update = toLocationUpdate(location);
    for (const cb of foregroundSubscribers) cb(update);
  };
  let refusal: unknown = new Error('Location is switched off');
  if (ask) {
    try {
      return await Location.watchPositionAsync(profile, onFix);
    } catch (err) {
      refusal = err;
    }
  }
  if (!(await Location.hasServicesEnabledAsync())) throw refusal;
  return Location.watchPositionAsync({ ...profile, mayShowUserSettingsDialog: false }, onFix);
}

/** Create the shared OS watch using the active tracking profile (`openWatch`). */
function startWatch({ ask = true }: { ask?: boolean } = {}): Promise<void> {
  subscriptionStarting = openWatch(ask).then(
    (sub) => {
      subscription = sub;
      subscriptionStarting = null;
      // Everyone unsubscribed, or the app went to the background, while the
      // watch was starting — tear it down.
      if (foregroundSubscribers.size === 0 || paused) {
        sub.remove();
        subscription = null;
      }
    },
    (err) => {
      // Clear the in-flight marker so the next start attempt can create a fresh
      // watch — a retained rejected promise would wedge tracking for the rest
      // of the app session.
      subscriptionStarting = null;
      throw err;
    },
  );
  return subscriptionStarting;
}

/**
 * Start continuous foreground location tracking. Multiple callers may subscribe;
 * the OS watch is created once and shared. A failed start rejects and leaves
 * `callback` unsubscribed.
 */
export async function startLocationTracking(callback: ForegroundLocationCallback): Promise<void> {
  foregroundSubscribers.add(callback);
  reconcileAppStateListener();
  if (AppState.currentState === 'background') paused = true;
  if (paused) {
    // Off screen: the watch starts when the app comes back.
    reconcileAutoBattery();
    return;
  }
  if (!subscription && !subscriptionStarting) {
    // The failure is this caller's to hear, through `subscriptionStarting`
    // below. Earlier subscribers' retry may have come round and stood aside for
    // this start, so it is booked again (cancelled below if nobody is left).
    startWatch().catch(retryWatchLater);
  }
  try {
    await subscriptionStarting;
  } catch (err) {
    // A failed start leaves no watch to feed the callback: unsubscribe it, or
    // it would stay in the set and receive a later caller's fixes as if its own
    // start had worked.
    foregroundSubscribers.delete(callback);
    reconcileAppStateListener();
    reconcileAutoBattery();
    throw err;
  }
  reconcileAutoBattery();
}

/**
 * Switch the tracking profile. A live foreground watch restarts with the new
 * cadence — subscribers keep receiving updates uninterrupted. Restart failure
 * reverts to the previous profile so subscribers are never stranded without a
 * watch.
 */
export async function setTrackingProfile(profile: TrackingProfile): Promise<void> {
  if (profile === activeProfile) return;
  const previous = activeProfile;
  activeProfile = profile;
  for (const listener of profileListeners) listener(profile);

  if (subscriptionStarting) {
    try {
      await subscriptionStarting;
    } catch {
      /* failed start — nothing to restart */
    }
  }

  if (subscription && foregroundSubscribers.size > 0) {
    subscription.remove();
    subscription = null;
    try {
      await startWatch({ ask: false });
    } catch (err) {
      activeProfile = previous;
      for (const listener of profileListeners) listener(previous);
      try {
        await startWatch({ ask: false });
      } catch {
        // Restore failed too: keep trying while anyone is subscribed.
        retryWatchLater();
      }
      throw err;
    }
  }
}

/**
 * Stop continuous foreground tracking.
 * With a callback: unsubscribes only that caller; the OS watch stops once the
 * last subscriber is gone. Without a callback: stops everything.
 */
export async function stopLocationTracking(callback?: ForegroundLocationCallback): Promise<void> {
  if (callback) {
    foregroundSubscribers.delete(callback);
  } else {
    foregroundSubscribers.clear();
  }
  if (foregroundSubscribers.size === 0 && subscription) {
    subscription.remove();
    subscription = null;
  }
  reconcileAppStateListener();
  reconcileAutoBattery();
}

// ---------------------------------------------------------------------------
// Battery watcher (live profile switching with hysteresis)
// ---------------------------------------------------------------------------

let batteryListener: Battery.Subscription | null = null;

/** True while a session is (being) tracked. */
function trackingActive(): boolean {
  return subscription != null || subscriptionStarting != null || foregroundSubscribers.size > 0;
}

/** Apply the battery policy to a level (with hysteresis). */
function handleBatteryLevel(level: number): void {
  if (level < 0) return; // unknown — leave the current profile alone
  if (activeProfile === 'saver') {
    if (level >= AUTO_SAVER_EXIT_BATTERY_THRESHOLD) {
      setTrackingProfile('standard').catch(() => {});
    }
  } else if (level < AUTO_SAVER_BATTERY_THRESHOLD) {
    setTrackingProfile('saver').catch(() => {});
  }
}

/**
 * Attach the battery listener exactly when it should be running (a live
 * session) and detach it otherwise. Idempotent. Guarded against SDK/test
 * environments that do not expose the battery listener API.
 */
function reconcileAutoBattery(): void {
  const canListen = typeof Battery.addBatteryLevelListener === 'function';
  const shouldListen = canListen && trackingActive();
  if (shouldListen && !batteryListener) {
    batteryListener = Battery.addBatteryLevelListener(({ batteryLevel }) => {
      handleBatteryLevel(batteryLevel);
    });
    // The listener only fires on change, so seed it with the current level.
    Battery.getBatteryLevelAsync()
      .then(handleBatteryLevel)
      .catch(() => {});
  } else if (!shouldListen && batteryListener) {
    batteryListener.remove();
    batteryListener = null;
  }
}

/**
 * One compass reading from the OS, as `Location.watchHeadingAsync` reports it.
 * `trueHeading` is -1 until the OS knows where it is (it needs the declination);
 * `accuracy` is Expo's 0–3 calibration level on both platforms (on iOS, 0 means
 * more than 50° of uncertainty).
 */
export interface CompassReading {
  trueHeading: number;
  magHeading: number;
  accuracy: number;
}

/**
 * The direction the phone is facing, in degrees clockwise from north, or null
 * when the compass cannot say: true north when the OS has it, magnetic north
 * otherwise. An uncalibrated reading (accuracy 0) is null rather than a
 * confident arrow pointing the wrong way.
 */
export function facingFromReading(reading: CompassReading): number | null {
  if (reading.accuracy <= 0) return null;
  const deg = reading.trueHeading >= 0 ? reading.trueHeading : reading.magHeading;
  if (!Number.isFinite(deg) || deg < 0) return null;
  return deg % 360;
}

/**
 * When the OS last worked out where the phone is (epoch ms), or null when it
 * cannot say. The foreground watch reports only after the phone has moved
 * `distanceInterval`, so a hiker standing still gets no callbacks while the OS
 * goes on fixing them in place; its last known position carries the time of
 * that latest fix. A cached read: no new GPS request is made.
 */
export async function latestOsFixTime(): Promise<number | null> {
  const loc = await Location.getLastKnownPositionAsync();
  return loc?.timestamp ?? null;
}

/**
 * Whether `facingFromReading` fell back to magnetic north: the OS had no true
 * heading yet (on Android, until it knows where the phone is). A magnetic
 * bearing can differ from the map's true north by 20° or more (NZ), so a
 * reading shown to the hiker must say which it is.
 */
export function isMagneticReading(reading: CompassReading): boolean {
  return !(reading.trueHeading >= 0);
}

/**
 * Watch the compass. Separate from the shared position watch: the heading
 * comes from the magnetometer, not GPS, so it reports which way the hiker is
 * facing even when standing still. Resolves to a handle whose `remove()` stops
 * the sensor.
 */
export function watchCompass(
  callback: (reading: CompassReading) => void,
): Promise<{ remove: () => void }> {
  return Location.watchHeadingAsync(callback);
}
