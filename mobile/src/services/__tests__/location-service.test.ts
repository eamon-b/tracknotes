import * as Location from 'expo-location';
import { AppState } from 'react-native';
import {
  getActiveTrackingProfile,
  startLocationTracking,
  stopLocationTracking,
  type LocationUpdate,
} from '../location-service';

const watch = Location.watchPositionAsync as jest.Mock;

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
    await Promise.resolve();
    expect(watch).toHaveBeenCalledTimes(2);

    await stopLocationTracking(a);
    expect(listeners.size).toBe(0);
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
