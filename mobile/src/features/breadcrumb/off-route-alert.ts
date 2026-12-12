/**
 * Off-route alerts: a haptic buzz and a local notification when the hiker goes
 * further from the trail than the distance THEY set (`offRouteAlertM` in the
 * breadcrumb settings; off until they set one).
 *
 * When it may fire is the approved boundary, and is the one rule here:
 *  - with the app open (in the foreground), whenever GPS is on;
 *  - in the background (screen locked, another app open), ONLY while a
 *    breadcrumb recording is active. The app has no background location at
 *    any other time, and an alert must never be the reason it does.
 *
 * It fires once on crossing out past the distance, and re-arms only when the
 * hiker comes back within it, so a hiker walking a parallel track is told
 * once, not on every fix.
 *
 * Kept in its own module, with no knowledge of where fixes come from, because
 * the guide's foreground off-trail buzz is being built separately; the two are
 * to be reconciled into one alert path. The guide feeds it foreground fixes
 * (`useOffRouteAlerts`) and the breadcrumb recorder feeds it the background
 * ones; both go through the same instance, so one crossing alerts once.
 */

import * as Haptics from 'expo-haptics';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { Platform } from 'react-native';

export interface OffRouteFixInput {
  /** Metres from the trail, or null when the fix could not be placed. */
  offTrailM: number | null;
  /** The hiker's alert distance in metres, or null when alerts are off. */
  thresholdM: number | null;
  /** Whether the app is in the foreground. */
  appActive: boolean;
  /** Whether a breadcrumb recording is running. */
  recordingActive: boolean;
}

/**
 * Whether an alert may fire at all right now: the app is open, or a
 * breadcrumb recording is running. Nothing else permits a background alert.
 */
export function offRouteAlertAllowed(appActive: boolean, recordingActive: boolean): boolean {
  return appActive || recordingActive;
}

/** The crossing detector: pure state, no side effects. */
export class OffRouteAlertState {
  private off = false;

  /** Feed one fix; true when this fix should raise an alert. */
  step(input: OffRouteFixInput): boolean {
    const { offTrailM, thresholdM } = input;
    if (thresholdM == null || !(thresholdM > 0)) {
      this.off = false;
      return false;
    }
    if (offTrailM == null) return false;
    if (offTrailM <= thresholdM) {
      this.off = false;
      return false;
    }
    if (this.off) return false;
    // A fix out past the distance while alerts may not fire (the app in the
    // background with nothing recording) does not count as told: the first
    // fix that may alert still does.
    if (!offRouteAlertAllowed(input.appActive, input.recordingActive)) return false;
    this.off = true;
    return true;
  }

  reset(): void {
    this.off = false;
  }
}

export const OFF_ROUTE_CHANNEL_ID = 'off-route';

let channelReady: Promise<void> | null = null;

function ensureChannel(): Promise<void> {
  if (Platform.OS !== 'android') return Promise.resolve();
  if (!channelReady) {
    channelReady = Notifications.setNotificationChannelAsync(OFF_ROUTE_CHANNEL_ID, {
      name: 'Off-route alerts',
      description: 'When you go further from the trail than the distance you set.',
      importance: AndroidImportance.HIGH,
      vibrationPattern: [0, 400, 200, 400],
    })
      .then(() => undefined)
      .catch(() => {
        channelReady = null;
      });
  }
  return channelReady;
}

let handlerSet = false;

/** Show our alerts as a banner even with the app open. */
function ensureForegroundHandler(): void {
  if (handlerSet) return;
  handlerSet = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

/**
 * Ask for permission to post alerts. Called when the hiker turns alerts on,
 * never before. Resolves whether notifications may be shown (the haptic works
 * either way).
 */
export async function requestOffRouteAlertPermission(): Promise<boolean> {
  try {
    await ensureChannel();
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) return true;
    const asked = await Notifications.requestPermissionsAsync();
    return asked.granted;
  } catch {
    return false;
  }
}

function formatMetres(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

/** Buzz and post the alert. Best effort: a failure here is never fatal. */
export async function raiseOffRouteAlert(offTrailM: number, thresholdM: number): Promise<void> {
  Promise.resolve()
    .then(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning))
    .catch(() => undefined);
  try {
    ensureForegroundHandler();
    await ensureChannel();
    await Notifications.scheduleNotificationAsync({
      content: {
        title: 'Off the trail',
        body: `You are ${formatMetres(offTrailM)} from the trail (your alert distance is ${formatMetres(thresholdM)}).`,
        sound: true,
      },
      // Immediately; on Android through the alert channel made above.
      trigger: Platform.OS === 'android' ? { channelId: OFF_ROUTE_CHANNEL_ID } : null,
    });
  } catch {
    // No permission, or no notification support: the buzz is all there is.
  }
}

/** The one detector every fix source shares. */
const shared = new OffRouteAlertState();

/** Feed a fix from any source; raises the alert when it crosses out. */
export function onOffRouteFix(input: OffRouteFixInput): boolean {
  const fire = shared.step(input);
  if (fire && input.offTrailM != null && input.thresholdM != null) {
    void raiseOffRouteAlert(input.offTrailM, input.thresholdM);
  }
  return fire;
}

/** Test seam. */
export function resetOffRouteAlertsForTests(): void {
  shared.reset();
}
