/**
 * Background location, for one purpose only: an armed breadcrumb recording.
 *
 * The rest of the app is foreground-only (`location-service.ts`). These
 * updates are started by the breadcrumb recorder when the hiker arms a
 * recording and stopped when it disarms; nothing else starts them. While they
 * run, Android shows a foreground-service notification saying what is being
 * recorded and how to stop it, and iOS shows its blue location indicator.
 *
 * The task is defined when this module loads (TaskManager requires it at the
 * top level, before the app renders): the root layout imports the recorder,
 * which imports this. The handler forwards fixes to whatever the recorder
 * registered. When nothing is registered, the JS context was started for the
 * task alone (the app had been closed), no recording is armed in it, so the
 * updates are stopped there and then: they never outlive the recording.
 */

import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import * as Notifications from 'expo-notifications';
import { AppState, Platform } from 'react-native';
import {
  getActiveTrackingProfile,
  toLocationUpdate,
  TRACKING_PROFILES,
  type LocationUpdate,
  type PermissionStatus,
} from './location-service';

export const BREADCRUMB_LOCATION_TASK = 'tracknotes-breadcrumb-location';

type BackgroundHandler = (updates: LocationUpdate[]) => void;

let handler: BackgroundHandler | null = null;

/** Where background fixes go; null when nothing is armed. */
export function setBackgroundLocationHandler(next: BackgroundHandler | null): void {
  handler = next;
}

interface TaskBody {
  data?: { locations?: Location.LocationObject[] };
  error?: unknown;
}

/** The task body, exported for tests. */
export async function handleBackgroundLocationTask({ data, error }: TaskBody): Promise<void> {
  if (error) return;
  if (!handler) {
    await stopBackgroundLocation().catch(() => undefined);
    return;
  }
  const locations = data?.locations ?? [];
  if (locations.length === 0) return;
  handler(locations.map(toLocationUpdate));
}

if (typeof TaskManager.defineTask === 'function') {
  TaskManager.defineTask(BREADCRUMB_LOCATION_TASK, (body) =>
    handleBackgroundLocationTask(body as TaskBody),
  );
}

function toStatus(status: string): PermissionStatus {
  if (status === 'granted') return 'granted';
  if (status === 'denied') return 'denied';
  return 'undetermined';
}

/** The "Always" / "Allow all the time" permission, without prompting. */
export async function getBackgroundPermissionStatus(): Promise<PermissionStatus> {
  const getter = Location.getBackgroundPermissionsAsync;
  if (typeof getter !== 'function') return 'undetermined';
  const { status } = await getter();
  return toStatus(status);
}

/**
 * Ask for background location. Only after the hiker has read the explanation
 * and chosen to allow it (`BackgroundLocationExplainer`), and only once
 * foreground location is granted, which the OS requires first.
 */
export async function requestBackgroundPermission(): Promise<PermissionStatus> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') return toStatus(fg.status);
  const { status } = await Location.requestBackgroundPermissionsAsync();
  return toStatus(status);
}

/**
 * On Android 13+ a foreground service's notification is hidden unless the app
 * may post notifications, and that notification is how the hiker sees the
 * recording with the app closed. So ask for it if it has not been answered
 * (never again once refused for good: the in-app banner remains).
 *
 * Only from a hiker's own action with the app on screen (the record sheet's
 * Start, an auto-record switch: `useBackgroundConsent().ensure()`), never from
 * `startBackgroundLocation`: that also runs with the phone locked (a battery
 * profile switch, an automatic recording starting or stopping), where a prompt
 * would appear unasked at the next unlock, or never answer at all and stall
 * everything waiting on it. Off screen this does nothing.
 */
export async function ensureRecordingNoticeAllowed(): Promise<void> {
  if (Platform.OS !== 'android') return;
  if (AppState.currentState !== 'active') return;
  try {
    const current = await Notifications.getPermissionsAsync();
    if (current.granted || current.canAskAgain === false) return;
    await Notifications.requestPermissionsAsync();
  } catch {
    // No notification support: the recording still runs, the banner says so.
  }
}

/** What the Android notification says while the updates run. */
export interface BackgroundNotice {
  title: string;
  body: string;
}

/**
 * Start (or restart with a new notice or cadence) the background updates, at
 * the current battery profile's cadence. Never prompts for anything: it runs
 * with the phone locked too (`ensureRecordingNoticeAllowed`).
 *
 * On Android the notification text only changes while the app is on screen:
 * a restart from the background keeps the cadence change but not a new text.
 */
export async function startBackgroundLocation(notice: BackgroundNotice): Promise<void> {
  const profile = TRACKING_PROFILES[getActiveTrackingProfile()];
  await Location.startLocationUpdatesAsync(BREADCRUMB_LOCATION_TASK, {
    accuracy: profile.accuracy,
    timeInterval: profile.timeInterval,
    distanceInterval: profile.distanceInterval,
    showsBackgroundLocationIndicator: true,
    pausesUpdatesAutomatically: false,
    activityType: Location.ActivityType?.Fitness,
    foregroundService: {
      notificationTitle: notice.title,
      notificationBody: notice.body,
      // The recording must not outlive the app: if it is closed, it stops.
      killServiceOnDestroy: true,
    },
  });
}

/** Whether the background updates are running. */
export async function isBackgroundLocationRunning(): Promise<boolean> {
  try {
    return await Location.hasStartedLocationUpdatesAsync(BREADCRUMB_LOCATION_TASK);
  } catch {
    return false;
  }
}

/** Stop the background updates if they run. */
export async function stopBackgroundLocation(): Promise<void> {
  if (await isBackgroundLocationRunning()) {
    await Location.stopLocationUpdatesAsync(BREADCRUMB_LOCATION_TASK);
  }
}
