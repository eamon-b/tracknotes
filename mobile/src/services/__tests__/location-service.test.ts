import * as Location from 'expo-location';
import { AppState } from 'react-native';
import {
  getActiveTrackingProfile,
  startLocationTracking,
  stopLocationTracking,
  WATCH_RETRY_MS,
  type LocationUpdate,
} from '../location-service';

const watch = Location.watchPositionAsync as jest.Mock;
const servicesOn = Location.hasServicesEnabledAsync as jest.Mock;

type WatchCallback = (location: Location.LocationObject) => void;

function fix(latitude: number): Location.LocationObject {
  return {
    coords: {
      latitude,
      longitude: 138,
      altitude: null,
      accuracy: 5,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
    },
    timestamp: 1,
  };
}

afterEach(async () => {
  await stopLocationTracking();
  watch.mockReset();
  watch.mockImplementation(() => Promise.resolve({ remove: jest.fn() }));
  servicesOn.mockReset();
  servicesOn.mockResolvedValue(true);
});

describe('startLocationTracking', () => {
  it('fans one OS watch out to every subscriber', async () => {
    let emit!: WatchCallback;
    watch.mockImplementation((_opts: unknown, cb: WatchCallback) => {
      emit = cb;
      return Promise.resolve({ remove: jest.fn() });
    });
    const a = jest.fn();
    const b = jest.fn();
    await startLocationTracking(a);
    await startLocationTracking(b);
    emit(fix(-35));

    expect(watch).toHaveBeenCalledTimes(1);
    expect(a).toHaveBeenCalledWith(expect.objectContaining({ latitude: -35 }));
    expect(b).toHaveBeenCalledWith(expect.objectContaining({ latitude: -35 }));
    expect(getActiveTrackingProfile()).toBe('standard');
  });

  it('unsubscribes the callback of a start that failed', async () => {
    servicesOn.mockResolvedValueOnce(false);
    watch.mockImplementationOnce(() => Promise.reject(new Error('location off')));
    const failed = jest.fn<void, [LocationUpdate]>();
    await expect(startLocationTracking(failed)).rejects.toThrow('location off');

    // A later caller's watch must not feed the failed caller's callback.
    let emit!: WatchCallback;
    watch.mockImplementation((_opts: unknown, cb: WatchCallback) => {
      emit = cb;
      return Promise.resolve({ remove: jest.fn() });
    });
    const later = jest.fn<void, [LocationUpdate]>();
    await startLocationTracking(later);
    emit(fix(-36));

    expect(later).toHaveBeenCalledTimes(1);
    expect(failed).not.toHaveBeenCalled();
  });

  it('uses GPS alone when the accuracy dialog is declined with location on', async () => {
    watch.mockImplementationOnce(() => Promise.reject(new Error('settings unsatisfied')));
    await startLocationTracking(jest.fn());
    expect(watch).toHaveBeenCalledTimes(2);
    expect(watch.mock.calls[1][0].mayShowUserSettingsDialog).toBe(false);
  });

  it('stops the OS watch when the last subscriber leaves', async () => {
    const remove = jest.fn();
    watch.mockImplementation(() => Promise.resolve({ remove }));
    const a = jest.fn();
    const b = jest.fn();
    await startLocationTracking(a);
    await startLocationTracking(b);
    await stopLocationTracking(a);
    expect(remove).not.toHaveBeenCalled();
    await stopLocationTracking(b);
    expect(remove).toHaveBeenCalledTimes(1);
  });
});

describe('foreground only', () => {
  function captureAppState() {
    const listeners = new Set<(s: string) => void>();
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((
      _: string,
      cb: (s: string) => void,
    ) => {
      listeners.add(cb);
      return { remove: () => listeners.delete(cb) };
    }) as never);
    const emit = (state: 'active' | 'background') => {
      Object.defineProperty(AppState, 'currentState', { value: state, configurable: true });
      for (const cb of [...listeners]) cb(state);
    };
    return { listeners, spy, emit };
  }

  afterEach(() => {
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
    jest.restoreAllMocks();
  });

  it('pauses the OS watch in the background and resumes it on return', async () => {
    const { listeners, emit } = captureAppState();
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
    const remove = jest.fn();
    watch.mockImplementation(() => Promise.resolve({ remove }));
    const a = jest.fn();
    await startLocationTracking(a);
    expect(watch).toHaveBeenCalledTimes(1);

    emit('background');
    expect(remove).toHaveBeenCalledTimes(1);

    emit('active');
    await new Promise(setImmediate);
    expect(watch).toHaveBeenCalledTimes(2);

    await stopLocationTracking(a);
    expect(listeners.size).toBe(0);
  });

  it('keeps trying a watch that will not come back, without the settings dialog', async () => {
    const { emit } = captureAppState();
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
    const a = jest.fn();
    await startLocationTracking(a);
    expect(watch.mock.calls[0][0].mayShowUserSettingsDialog).toBeUndefined();

    jest.useFakeTimers();
    try {
      emit('background');
      watch.mockImplementation(() => Promise.reject(new Error('location is off')));
      emit('active');
      await jest.advanceTimersByTimeAsync(0);
      expect(watch).toHaveBeenCalledTimes(2);
      expect(watch.mock.calls[1][0].mayShowUserSettingsDialog).toBe(false);

      let report!: WatchCallback;
      watch.mockImplementation((_options: unknown, cb: WatchCallback) => {
        report = cb;
        return Promise.resolve({ remove: jest.fn() });
      });
      await jest.advanceTimersByTimeAsync(WATCH_RETRY_MS);
      expect(watch).toHaveBeenCalledTimes(3);
      report(fix(-37));
      expect(a).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(WATCH_RETRY_MS * 3);
      expect(watch).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it('waits for location to be switched back on rather than starting a silent watch', async () => {
    const { emit } = captureAppState();
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
    await startLocationTracking(jest.fn());
    jest.useFakeTimers();
    try {
      servicesOn.mockResolvedValue(false);
      emit('background');
      emit('active');
      await jest.advanceTimersByTimeAsync(WATCH_RETRY_MS * 2);
      expect(watch).toHaveBeenCalledTimes(1);

      servicesOn.mockResolvedValue(true);
      await jest.advanceTimersByTimeAsync(WATCH_RETRY_MS);
      expect(watch).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops trying in the background and once nobody is subscribed', async () => {
    const { emit } = captureAppState();
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
    const a = jest.fn();
    await startLocationTracking(a);
    jest.useFakeTimers();
    try {
      watch.mockImplementation(() => Promise.reject(new Error('location is off')));
      emit('background');
      emit('active');
      await jest.advanceTimersByTimeAsync(0);
      emit('background');
      await jest.advanceTimersByTimeAsync(WATCH_RETRY_MS * 3);
      expect(watch).toHaveBeenCalledTimes(2);
      emit('active');
      await jest.advanceTimersByTimeAsync(0);
      await stopLocationTracking(a);
      await jest.advanceTimersByTimeAsync(WATCH_RETRY_MS * 3);
      expect(watch).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps trying after another screen asks for location and is refused', async () => {
    const { emit } = captureAppState();
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
    const a = jest.fn();
    await startLocationTracking(a);
    jest.useFakeTimers();
    try {
      watch.mockImplementation(() => Promise.reject(new Error('location is off')));
      emit('background');
      emit('active');
      await jest.advanceTimersByTimeAsync(0);

      // The second subscriber's start puts up the settings dialog, which is
      // still open when the first one's retry comes round, and is dismissed.
      servicesOn.mockResolvedValue(false);
      let dismiss!: (err: Error) => void;
      watch.mockImplementation(() => new Promise((_resolve, reject) => (dismiss = reject)));
      const second = expect(startLocationTracking(jest.fn())).rejects.toThrow('dismissed');
      await jest.advanceTimersByTimeAsync(WATCH_RETRY_MS);
      dismiss(new Error('dismissed'));
      await second;
      servicesOn.mockResolvedValue(true);

      let report!: WatchCallback;
      watch.mockImplementation((_options: unknown, cb: WatchCallback) => {
        report = cb;
        return Promise.resolve({ remove: jest.fn() });
      });
      await jest.advanceTimersByTimeAsync(WATCH_RETRY_MS);
      expect(report).toBeDefined();
      report(fix(-37));
      expect(a).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not start the OS watch while the app is in the background', async () => {
    const { emit } = captureAppState();
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true });
    const a = jest.fn();
    await startLocationTracking(a);
    expect(watch).not.toHaveBeenCalled();
    emit('active');
    await Promise.resolve();
    expect(watch).toHaveBeenCalledTimes(1);
  });

  it('tears down a watch that lands after the app went to the background', async () => {
    const { emit } = captureAppState();
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
    const remove = jest.fn();
    let land!: () => void;
    watch.mockImplementation(
      () =>
        new Promise((resolve) => {
          land = () => resolve({ remove });
        }),
    );
    const started = startLocationTracking(jest.fn());
    emit('background');
    land();
    await started;
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
