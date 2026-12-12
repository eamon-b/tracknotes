import * as Haptics from 'expo-haptics';
import * as Notifications from 'expo-notifications';
import {
  offRouteAlertAllowed,
  onOffRouteFix,
  OffRouteAlertState,
  resetOffRouteAlertsForTests,
} from '../off-route-alert';

const base = { thresholdM: 100, appActive: true, recordingActive: false };

describe('offRouteAlertAllowed', () => {
  it('allows alerts with the app open, whether or not a breadcrumb records', () => {
    expect(offRouteAlertAllowed(true, false)).toBe(true);
    expect(offRouteAlertAllowed(true, true)).toBe(true);
  });

  it('allows a background alert only while a breadcrumb is recording', () => {
    expect(offRouteAlertAllowed(false, true)).toBe(true);
    expect(offRouteAlertAllowed(false, false)).toBe(false);
  });
});

describe('OffRouteAlertState', () => {
  it('fires once on crossing out past the hiker’s distance and re-arms on coming back', () => {
    const s = new OffRouteAlertState();
    expect(s.step({ ...base, offTrailM: 40 })).toBe(false);
    expect(s.step({ ...base, offTrailM: 100 })).toBe(false); // at the distance is not past it
    expect(s.step({ ...base, offTrailM: 140 })).toBe(true);
    expect(s.step({ ...base, offTrailM: 300 })).toBe(false);
    expect(s.step({ ...base, offTrailM: 60 })).toBe(false);
    expect(s.step({ ...base, offTrailM: 150 })).toBe(true);
  });

  it('never fires with alerts off (no distance set)', () => {
    const s = new OffRouteAlertState();
    expect(s.step({ ...base, thresholdM: null, offTrailM: 5000 })).toBe(false);
  });

  it('in the background with nothing recording, stays silent and does not count as told', () => {
    const s = new OffRouteAlertState();
    const locked = { ...base, appActive: false };
    expect(s.step({ ...locked, offTrailM: 500 })).toBe(false);
    // The recording starts (or the app comes back): the first allowed fix alerts.
    expect(s.step({ ...locked, recordingActive: true, offTrailM: 520 })).toBe(true);
  });

  it('in the background while recording, alerts', () => {
    const s = new OffRouteAlertState();
    expect(s.step({ ...base, appActive: false, recordingActive: true, offTrailM: 200 })).toBe(true);
  });

  it('a fix that could not be placed changes nothing', () => {
    const s = new OffRouteAlertState();
    expect(s.step({ ...base, offTrailM: 200 })).toBe(true);
    expect(s.step({ ...base, offTrailM: null })).toBe(false);
    expect(s.step({ ...base, offTrailM: 210 })).toBe(false);
  });
});

describe('onOffRouteFix', () => {
  beforeEach(() => {
    resetOffRouteAlertsForTests();
    jest.clearAllMocks();
  });

  it('buzzes and posts a notification when it fires', async () => {
    expect(onOffRouteFix({ ...base, offTrailM: 250 })).toBe(true);
    await new Promise((r) => setImmediate(r));
    expect(Haptics.notificationAsync).toHaveBeenCalledWith('warning');
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    const content = (Notifications.scheduleNotificationAsync as jest.Mock).mock.calls[0][0].content;
    expect(content.body).toContain('250 m');
    expect(content.body).toContain('100 m');
  });

  it('does nothing in the background without a recording', async () => {
    expect(onOffRouteFix({ ...base, appActive: false, offTrailM: 250 })).toBe(false);
    await new Promise((r) => setImmediate(r));
    expect(Haptics.notificationAsync).not.toHaveBeenCalled();
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });
});
