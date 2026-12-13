import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { AppState } from 'react-native';
import { createMigratedTestDb } from '../../../db/__tests__/test-helpers';
import type { TestDatabase } from '../../../db/__tests__/sqlite-test-adapter';
import * as repo from '../../../db/breadcrumbs-repo';
import { setTrackingProfile, type LocationUpdate } from '../../../services/location-service';
import { handleBackgroundLocationTask } from '../../../services/background-location';
import { useBreadcrumbSettingsStore } from '../../../state/breadcrumb-settings-store';
import {
  flushBreadcrumbRecorder,
  refreshBreadcrumbArming,
  resetBreadcrumbRecorderForTests,
  restoreBreadcrumbsOnLaunch,
  setBreadcrumbGuide,
  startManualRecording,
  stopRecording,
  useBreadcrumbStore,
  type BreadcrumbGuide,
} from '../breadcrumb-recorder';
import { onOffRouteFix, resetOffRouteAlertsForTests } from '../off-route-alert';

let mockDb: TestDatabase;
jest.mock('../../../db/database', () => ({
  getDatabase: () => Promise.resolve(mockDb),
}));

// The shared foreground watch: capture the recorder's subscription.
const mockForegroundSubscribers = new Set<(u: LocationUpdate) => void>();
jest.mock('../../../services/location-service', () => {
  const actual = jest.requireActual('../../../services/location-service');
  return {
    ...actual,
    startLocationTracking: jest.fn(async (cb: (u: LocationUpdate) => void) => {
      mockForegroundSubscribers.add(cb);
    }),
    stopLocationTracking: jest.fn(async (cb: (u: LocationUpdate) => void) => {
      mockForegroundSubscribers.delete(cb);
    }),
  };
});

const loc = Location as jest.Mocked<typeof Location>;
let backgroundRunning = false;

/** A straight trail due north from (-35, 149): ~111 m and 0.1112 km a point. */
const POINTS = Array.from({ length: 200 }, (_, i) => ({
  lat: -35 + i * 0.001,
  lon: 149,
  dist: i * 0.1112,
}));

function guide(overrides: Partial<BreadcrumbGuide> = {}): BreadcrumbGuide {
  return {
    trailId: 'aawt',
    trailName: 'Australian Alps Walking Track',
    points: POINTS,
    sections: [],
    gpsOn: true,
    ...overrides,
  };
}

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 13, 0, 0, 0);

/** A fix `i` points along, `offM` metres east of the line, at minute `m`. */
function at(i: number, m: number, offM = 0): LocationUpdate {
  return {
    latitude: -35 + i * 0.001,
    // ~91 m per 0.001° of longitude at 35° S.
    longitude: 149 + (offM / 91) * 0.001,
    altitude: 800,
    accuracy: 5,
    heading: null,
    speed: null,
    timestamp: T0 + m * MIN,
  };
}

async function feed(...updates: LocationUpdate[]) {
  for (const u of updates) for (const cb of [...mockForegroundSubscribers]) cb(u);
  await flushBreadcrumbRecorder();
}

/** Turn one automatic trigger on for one trail (the guide's, by default). */
function optIn(kind: 'offTrail' | 'offTrackSections', trailId = 'aawt') {
  useBreadcrumbSettingsStore.getState().setAutoRecord(trailId, trailId, kind, true);
}

/** Let pending promises run until `done` holds (at most 50 turns). */
async function waitFor(done: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !done(); i++) await new Promise((r) => setImmediate(r));
}

function setAppState(state: 'active' | 'background') {
  Object.defineProperty(AppState, 'currentState', { value: state, configurable: true });
}

beforeEach(async () => {
  mockDb = await createMigratedTestDb();
  await resetBreadcrumbRecorderForTests();
  resetOffRouteAlertsForTests();
  mockForegroundSubscribers.clear();
  backgroundRunning = false;
  jest.clearAllMocks();
  loc.getBackgroundPermissionsAsync.mockResolvedValue({ status: 'granted' } as never);
  loc.startLocationUpdatesAsync.mockImplementation(async () => {
    backgroundRunning = true;
  });
  loc.stopLocationUpdatesAsync.mockImplementation(async () => {
    backgroundRunning = false;
  });
  loc.hasStartedLocationUpdatesAsync.mockImplementation(async () => backgroundRunning);
  useBreadcrumbSettingsStore.setState({
    autoRecordByTrail: {},
    backOnTrailMinutes: 10,
    offRouteAlertM: null,
    backgroundExplained: true,
  });
  setAppState('active');
});

describe('arming: background location only while armed', () => {
  it('a guide with GPS on and no trigger turned on arms nothing', async () => {
    await setBreadcrumbGuide(guide());
    expect(useBreadcrumbStore.getState().armed).toBe(false);
    expect(loc.startLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(mockForegroundSubscribers.size).toBe(0);
  });

  it('an automatic trigger arms only while a guide has location on', async () => {
    optIn('offTrail');
    await setBreadcrumbGuide(guide({ gpsOn: false }));
    expect(useBreadcrumbStore.getState().armed).toBe(false);
    expect(loc.startLocationUpdatesAsync).not.toHaveBeenCalled();

    await setBreadcrumbGuide(guide({ gpsOn: true }));
    expect(useBreadcrumbStore.getState()).toMatchObject({
      armed: true,
      watching: { trailId: 'aawt', offTrail: true, offTrackSections: false },
      background: 'on',
    });
    expect(backgroundRunning).toBe(true);
    const options = loc.startLocationUpdatesAsync.mock.calls[0][1]!;
    expect(options.showsBackgroundLocationIndicator).toBe(true);
    expect(options.foregroundService?.notificationTitle).toBe('Breadcrumb auto-record is on');
    expect(options.foregroundService?.notificationBody).toContain('turn auto-record off');

    // Location off in the guide: disarmed, background stopped.
    await setBreadcrumbGuide(guide({ gpsOn: false }));
    expect(useBreadcrumbStore.getState().armed).toBe(false);
    expect(backgroundRunning).toBe(false);
    expect(mockForegroundSubscribers.size).toBe(0);
  });

  it('turning the trigger off disarms, as does closing the guide', async () => {
    optIn('offTrail');
    await setBreadcrumbGuide(guide());
    expect(backgroundRunning).toBe(true);
    useBreadcrumbSettingsStore.getState().clearAutoRecord('aawt');
    await refreshBreadcrumbArming();
    expect(backgroundRunning).toBe(false);

    optIn('offTrail');
    await refreshBreadcrumbArming();
    expect(backgroundRunning).toBe(true);
    await setBreadcrumbGuide(null);
    expect(backgroundRunning).toBe(false);
    expect(useBreadcrumbStore.getState().armed).toBe(false);
  });

  it('the section trigger is inert on a trail that marks no sections', async () => {
    optIn('offTrackSections');
    await setBreadcrumbGuide(guide({ sections: [] }));
    expect(useBreadcrumbStore.getState().armed).toBe(false);
    expect(loc.startLocationUpdatesAsync).not.toHaveBeenCalled();
  });

  it('without background permission records in the foreground only, and never starts background updates', async () => {
    loc.getBackgroundPermissionsAsync.mockResolvedValue({ status: 'denied' } as never);
    await setBreadcrumbGuide(guide());
    await startManualRecording({ kind: 'manual' });
    expect(useBreadcrumbStore.getState()).toMatchObject({
      armed: true,
      background: 'foreground-only',
    });
    expect(loc.startLocationUpdatesAsync).not.toHaveBeenCalled();
    await feed(at(1, 0), at(2, 1));
    expect(useBreadcrumbStore.getState().recording?.pointCount).toBe(2);
  });
  it('says it is starting, not foreground-only, until the background updates are up', async () => {
    let release!: () => void;
    loc.startLocationUpdatesAsync.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            backgroundRunning = true;
            resolve();
          };
        }),
    );
    await setBreadcrumbGuide(guide({ gpsOn: false }));
    const started = startManualRecording({ kind: 'manual' });
    await waitFor(() => loc.startLocationUpdatesAsync.mock.calls.length > 0);
    expect(useBreadcrumbStore.getState()).toMatchObject({ armed: true, background: 'starting' });
    release();
    await started;
    expect(useBreadcrumbStore.getState().background).toBe('on');
  });
});

describe('manual recording', () => {
  it('arms on Record, records, and on Stop finishes the track and stops background location', async () => {
    await setBreadcrumbGuide(guide({ gpsOn: false }));
    await startManualRecording({ kind: 'manual' });
    const rec = useBreadcrumbStore.getState().recording!;
    expect(rec.trigger).toBe('manual');
    expect(backgroundRunning).toBe(true);
    expect(
      loc.startLocationUpdatesAsync.mock.calls.at(-1)![1]!.foregroundService?.notificationTitle,
    ).toBe('Recording your breadcrumb track');

    await feed(at(1, 0), at(2, 1), at(3, 2));
    expect(useBreadcrumbStore.getState().livePath).toHaveLength(3);

    await stopRecording();
    expect(useBreadcrumbStore.getState()).toMatchObject({ recording: null, armed: false });
    expect(backgroundRunning).toBe(false);
    const track = await repo.getTrack(mockDb as never, rec.trackId);
    expect(track).toMatchObject({ pointCount: 3, endedAt: new Date(T0 + 2 * MIN).toISOString() });
  });

  it('thins fixes closer than 10 m', async () => {
    await setBreadcrumbGuide(guide());
    await startManualRecording({ kind: 'manual' });
    const a = at(1, 0);
    const b = { ...a, latitude: a.latitude + 0.00003, timestamp: a.timestamp + 1000 }; // ~3 m
    await feed(a, b, at(2, 1));
    expect(useBreadcrumbStore.getState().recording?.pointCount).toBe(2);
  });

  it('stops by itself at the chosen km', async () => {
    await setBreadcrumbGuide(guide());
    await startManualRecording({ kind: 'at-km', km: 0.5 }, 0.5);
    await feed(at(2, 0), at(3, 1), at(4, 2));
    expect(useBreadcrumbStore.getState().recording).not.toBeNull();
    await feed(at(5, 3)); // 0.556 km: crossed
    expect(useBreadcrumbStore.getState().recording).toBeNull();
    expect(backgroundRunning).toBe(false);
  });

  it('back-on-trail stops only after leaving and the minutes back', async () => {
    await setBreadcrumbGuide(guide());
    await startManualRecording({ kind: 'back-on-trail', minutes: 10 });
    await feed(at(1, 0), at(2, 20)); // on the trail throughout: keeps going
    expect(useBreadcrumbStore.getState().recording).not.toBeNull();
    await feed(at(3, 21, 200), at(4, 22), at(5, 31));
    expect(useBreadcrumbStore.getState().recording).not.toBeNull();
    await feed(at(6, 32));
    expect(useBreadcrumbStore.getState().recording).toBeNull();
  });
});

describe('automatic recording', () => {
  it('off the trail: starts at the point the hiker left, and stops once back on the trail for the minutes set', async () => {
    optIn('offTrail');
    useBreadcrumbSettingsStore.setState({ backOnTrailMinutes: 5 });
    await setBreadcrumbGuide(guide());
    await feed(at(1, 0), at(2, 1), at(3, 2, 20)); // on the trail (20 m is within 50 m)
    expect(useBreadcrumbStore.getState().recording).toBeNull();

    await feed(at(4, 3, 150));
    const rec = useBreadcrumbStore.getState().recording!;
    expect(rec.trigger).toBe('off-trail');
    expect(rec.autoStop).toEqual({ kind: 'back-on-trail', minutes: 5 });
    // The recording begins with the last on-trail fix, from the ring buffer.
    const first = (await repo.getTrackPoints(mockDb as never, rec.trackId))[0];
    expect(first.timeMs).toBe(T0 + 2 * MIN);
    // The notification already covers a recording: no restart to change it,
    // which with the phone locked could not change it anyway.
    expect(loc.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
    expect(
      loc.startLocationUpdatesAsync.mock.calls[0][1]!.foregroundService?.notificationBody,
    ).toContain('while you record one yourself');

    await feed(at(5, 4, 300), at(6, 6), at(7, 10));
    expect(useBreadcrumbStore.getState().recording).not.toBeNull();
    await feed(at(8, 11));
    expect(useBreadcrumbStore.getState().recording).toBeNull();
    // Still watching: the trigger is on and the guide has location on.
    expect(useBreadcrumbStore.getState()).toMatchObject({
      armed: true,
      watching: { offTrail: true },
    });
    expect(backgroundRunning).toBe(true);
    expect((await repo.getTrack(mockDb as never, rec.trackId))!.endedAt).not.toBeNull();
  });

  it('in a marked off-track section: starts on entering it', async () => {
    optIn('offTrackSections');
    useBreadcrumbSettingsStore.setState({ backOnTrailMinutes: 5 });
    await setBreadcrumbGuide(guide({ sections: [{ startKm: 1, endKm: 1.5, kind: 'pathless' }] }));
    expect(useBreadcrumbStore.getState().watching).toEqual({
      trailId: 'aawt',
      offTrail: false,
      offTrackSections: true,
    });
    await feed(at(7, 0), at(8, 1));
    expect(useBreadcrumbStore.getState().recording).toBeNull();
    await feed(at(9, 2)); // 1.0 km
    expect(useBreadcrumbStore.getState().recording?.trigger).toBe('off-track-section');
    await feed(at(12, 5), at(14, 8), at(15, 12)); // out of the section at 1.67 km from minute 12
    expect(useBreadcrumbStore.getState().recording).not.toBeNull();
    await feed(at(16, 17));
    expect(useBreadcrumbStore.getState().recording).toBeNull();
  });

  it('takes fixes delivered by the background task, once each', async () => {
    optIn('offTrail');
    await setBreadcrumbGuide(guide());
    const toObject = (u: LocationUpdate) => ({
      coords: {
        latitude: u.latitude,
        longitude: u.longitude,
        altitude: u.altitude,
        accuracy: u.accuracy,
        heading: null,
        speed: null,
        altitudeAccuracy: null,
      },
      timestamp: u.timestamp,
    });
    await handleBackgroundLocationTask({
      data: { locations: [at(1, 0), at(2, 1, 200), at(3, 2, 250)].map(toObject) as never },
    });
    await flushBreadcrumbRecorder();
    // The same fix again from the foreground watch is ignored.
    await feed(at(3, 2, 250));
    const rec = useBreadcrumbStore.getState().recording!;
    expect(rec.trigger).toBe('off-trail');
    expect(rec.pointCount).toBe(3);
  });
});

describe('with the phone locked', () => {
  it('an automatic recording starts and stops without prompting or restarting the updates', async () => {
    optIn('offTrail');
    useBreadcrumbSettingsStore.setState({ backOnTrailMinutes: 5 });
    await setBreadcrumbGuide(guide());
    setAppState('background');
    await feed(at(1, 0), at(2, 1, 150));
    expect(useBreadcrumbStore.getState().recording?.trigger).toBe('off-trail');
    await feed(at(3, 2), at(4, 8));
    expect(useBreadcrumbStore.getState().recording).toBeNull();
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(loc.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
  });

  it('a battery-profile restart off screen never prompts, and Stop still works', async () => {
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: false,
      canAskAgain: true,
      status: 'undetermined',
    });
    // A prompt that never answers must not hold anything up.
    (Notifications.requestPermissionsAsync as jest.Mock).mockReturnValue(new Promise(() => {}));
    await setBreadcrumbGuide(guide());
    await startManualRecording({ kind: 'manual' });
    setAppState('background');
    await setTrackingProfile('saver');
    await flushBreadcrumbRecorder();
    expect(loc.startLocationUpdatesAsync).toHaveBeenCalledTimes(2);
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    await feed(at(1, 0), at(2, 1));
    expect(useBreadcrumbStore.getState().recording?.pointCount).toBe(2);
    await stopRecording();
    expect(useBreadcrumbStore.getState().recording).toBeNull();
    expect(backgroundRunning).toBe(false);
    await setTrackingProfile('standard');
  });

  it('back on screen, a text that went stale off screen is put right', async () => {
    const listeners: ((s: string) => void)[] = [];
    const add = jest.spyOn(AppState, 'addEventListener').mockImplementation(((
      _: string,
      cb: (s: string) => void,
    ) => {
      listeners.push(cb);
      return { remove: () => listeners.splice(listeners.indexOf(cb), 1) };
    }) as never);
    try {
      optIn('offTrail');
      await setBreadcrumbGuide(guide());
      expect(listeners).toHaveLength(1);
      // Off screen the guide's triggers change (e.g. a sync): the restart
      // there cannot change the text, so it is not taken as shown.
      setAppState('background');
      optIn('offTrackSections');
      await setBreadcrumbGuide(guide({ sections: [{ startKm: 1, endKm: 2, kind: 'pathless' }] }));
      expect(loc.startLocationUpdatesAsync).toHaveBeenCalledTimes(2);
      setAppState('active');
      listeners[0]('active');
      await flushBreadcrumbRecorder();
      expect(loc.startLocationUpdatesAsync).toHaveBeenCalledTimes(3);
      expect(
        loc.startLocationUpdatesAsync.mock.calls[2][1]!.foregroundService?.notificationBody,
      ).toContain('marked off-track section');
      // Nothing stale: coming back again restarts nothing.
      listeners[0]('active');
      await flushBreadcrumbRecorder();
      expect(loc.startLocationUpdatesAsync).toHaveBeenCalledTimes(3);
    } finally {
      add.mockRestore();
    }
  });

  it('back on screen, picks up background location just allowed in settings', async () => {
    const listeners: ((s: string) => void)[] = [];
    const add = jest.spyOn(AppState, 'addEventListener').mockImplementation(((
      _: string,
      cb: (s: string) => void,
    ) => {
      listeners.push(cb);
      return { remove: () => undefined };
    }) as never);
    try {
      loc.getBackgroundPermissionsAsync.mockResolvedValue({ status: 'denied' } as never);
      await setBreadcrumbGuide(guide());
      await startManualRecording({ kind: 'manual' });
      expect(useBreadcrumbStore.getState().background).toBe('foreground-only');
      loc.getBackgroundPermissionsAsync.mockResolvedValue({ status: 'granted' } as never);
      listeners[0]('active');
      await flushBreadcrumbRecorder();
      expect(useBreadcrumbStore.getState().background).toBe('on');
      expect(backgroundRunning).toBe(true);
    } finally {
      add.mockRestore();
    }
  });
});

describe('background task and launch', () => {
  it('the task stops the updates when nothing is armed in its JS context', async () => {
    backgroundRunning = true;
    await handleBackgroundLocationTask({ data: { locations: [] } });
    expect(loc.stopLocationUpdatesAsync).toHaveBeenCalled();
    expect(backgroundRunning).toBe(false);
  });

  it('launch stops leftover background updates and closes a track left open', async () => {
    backgroundRunning = true;
    await repo.createTrack(mockDb as never, {
      id: 'b_open',
      trailId: 'aawt',
      trailName: null,
      name: 'x',
      trigger: 'manual',
      startedAt: new Date(T0).toISOString(),
    });
    await restoreBreadcrumbsOnLaunch();
    expect(backgroundRunning).toBe(false);
    expect((await repo.getTrack(mockDb as never, 'b_open'))!.endedAt).toBe(
      new Date(T0).toISOString(),
    );
  });
});

describe('off-route alerts in the background', () => {
  it('fire with the screen locked only while a breadcrumb records', async () => {
    optIn('offTrackSections');
    useBreadcrumbSettingsStore.setState({ offRouteAlertM: 100 });
    // Armed (watching for a far-away section), nothing recording.
    await setBreadcrumbGuide(guide({ sections: [{ startKm: 20, endKm: 21, kind: 'x' }] }));
    setAppState('background');
    await feed(at(1, 0), at(2, 1, 400));
    await new Promise((r) => setImmediate(r));
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();

    await startManualRecording({ kind: 'manual' });
    await feed(at(3, 2, 420));
    await new Promise((r) => setImmediate(r));
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
  });
});

describe('per-trail opt-in', () => {
  it('everything is off by default: no trail has a trigger, and off-route alerts are off', async () => {
    const s = useBreadcrumbSettingsStore.getInitialState();
    expect(s.autoRecordByTrail).toEqual({});
    expect(s.offRouteAlertM).toBeNull();
    await setBreadcrumbGuide(guide());
    expect(useBreadcrumbStore.getState().armed).toBe(false);
  });

  it('a trigger turned on for one trail does not arm another', async () => {
    optIn('offTrail', 'other-trail');
    optIn('offTrackSections', 'other-trail');
    await setBreadcrumbGuide(guide({ sections: [{ startKm: 1, endKm: 2, kind: 'x' }] }));
    expect(useBreadcrumbStore.getState()).toMatchObject({ armed: false, watching: null });
    expect(loc.startLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(mockForegroundSubscribers.size).toBe(0);
    // Leaving that trail does not start a recording here.
    await setBreadcrumbGuide(guide({ gpsOn: true }));
    expect(useBreadcrumbStore.getState().recording).toBeNull();

    // Turned on for this trail: now it arms, for this trail only.
    optIn('offTrail');
    await refreshBreadcrumbArming();
    expect(useBreadcrumbStore.getState().watching).toMatchObject({ trailId: 'aawt' });
    expect(backgroundRunning).toBe(true);
  });

  it('the setting is kept per trail: turning one off leaves the other on', () => {
    const st = useBreadcrumbSettingsStore.getState();
    st.setAutoRecord('a', 'Trail A', 'offTrail', true);
    st.setAutoRecord('b', 'Trail B', 'offTrail', true);
    useBreadcrumbSettingsStore.getState().clearAutoRecord('a');
    const byTrail = useBreadcrumbSettingsStore.getState().autoRecordByTrail;
    expect(byTrail.a).toBeUndefined();
    expect(byTrail.b).toEqual({ name: 'Trail B', offTrail: true, offTrackSections: false });
  });

  it('on a trail not opted in, nothing runs in the background and alerts are foreground-only', async () => {
    useBreadcrumbSettingsStore.setState({ offRouteAlertM: 100 });
    await setBreadcrumbGuide(guide());
    expect(useBreadcrumbStore.getState().background).toBe('off');
    expect(loc.startLocationUpdatesAsync).not.toHaveBeenCalled();

    // The guide's own (foreground) fixes feed the alert: locked, silent.
    resetOffRouteAlertsForTests();
    expect(
      onOffRouteFix({ offTrailM: 400, thresholdM: 100, appActive: false, recordingActive: false }),
    ).toBe(false);
    // Open, it fires.
    expect(
      onOffRouteFix({ offTrailM: 400, thresholdM: 100, appActive: true, recordingActive: false }),
    ).toBe(true);
    expect(loc.startLocationUpdatesAsync).not.toHaveBeenCalled();
  });

  it('an opted-in trigger without the background permission watches in the foreground only', async () => {
    loc.getBackgroundPermissionsAsync.mockResolvedValue({ status: 'denied' } as never);
    optIn('offTrail');
    await setBreadcrumbGuide(guide());
    expect(useBreadcrumbStore.getState()).toMatchObject({
      armed: true,
      background: 'foreground-only',
    });
    expect(loc.startLocationUpdatesAsync).not.toHaveBeenCalled();
    await feed(at(1, 0), at(2, 1, 200));
    expect(useBreadcrumbStore.getState().recording?.trigger).toBe('off-trail');
    expect(loc.startLocationUpdatesAsync).not.toHaveBeenCalled();
  });
});
