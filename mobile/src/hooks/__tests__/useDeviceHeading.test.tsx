/**
 * useDeviceHeading: the compass runs only while enabled, publishes a heading
 * only once it has turned a few degrees, and falls back to null (the dot) when
 * the reading is uncalibrated.
 */

import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import * as Location from 'expo-location';
import { headingDelta, useCompass, useDeviceHeading, type CompassState } from '../useDeviceHeading';
import {
  facingFromReading,
  isMagneticReading,
  type CompassReading,
} from '../../services/location-service';

const watchHeading = Location.watchHeadingAsync as jest.Mock;

describe('facingFromReading', () => {
  it('prefers true north, falling back to magnetic', () => {
    expect(facingFromReading({ trueHeading: 90, magHeading: 80, accuracy: 3 })).toBe(90);
    expect(facingFromReading({ trueHeading: -1, magHeading: 80, accuracy: 3 })).toBe(80);
  });

  it('is null for an uncalibrated or missing reading', () => {
    expect(facingFromReading({ trueHeading: 90, magHeading: 80, accuracy: 0 })).toBeNull();
    expect(facingFromReading({ trueHeading: -1, magHeading: -1, accuracy: 3 })).toBeNull();
  });

  it('wraps 360 to 0', () => {
    expect(facingFromReading({ trueHeading: 360, magHeading: 0, accuracy: 2 })).toBe(0);
    expect(isMagneticReading({ trueHeading: -1, magHeading: 80, accuracy: 3 })).toBe(true);
    expect(isMagneticReading({ trueHeading: 90, magHeading: 80, accuracy: 3 })).toBe(false);
  });
});

describe('headingDelta', () => {
  it('measures the short way round', () => {
    expect(headingDelta(350, 10)).toBe(20);
    expect(headingDelta(10, 350)).toBe(20);
    expect(headingDelta(0, 180)).toBe(180);
  });
});

describe('useDeviceHeading', () => {
  let emit: (r: CompassReading) => void;
  let remove: jest.Mock;
  let result: number | null;

  function Probe({ enabled }: { enabled: boolean }) {
    result = useDeviceHeading(enabled);
    return null;
  }

  beforeEach(() => {
    remove = jest.fn();
    watchHeading.mockReset();
    watchHeading.mockImplementation((cb: (r: CompassReading) => void) => {
      emit = cb;
      return Promise.resolve({ remove });
    });
  });

  const flush = () => act(async () => {});
  const reading = (deg: number, accuracy = 3) => ({ trueHeading: deg, magHeading: deg, accuracy });

  it('leaves the compass off while disabled', async () => {
    act(() => {
      TestRenderer.create(<Probe enabled={false} />);
    });
    await flush();
    expect(watchHeading).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  it('ignores jitter, follows real turns, and stops the sensor when disabled', async () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<Probe enabled />);
    });
    await flush();

    act(() => emit(reading(100)));
    expect(result).toBe(100);
    act(() => emit(reading(101.5)));
    expect(result).toBe(100);
    act(() => emit(reading(110)));
    expect(result).toBe(110);
    // Across north counts the short way: 359° → 1° is a 2° wobble, 359° → 5° a turn.
    act(() => emit(reading(359)));
    act(() => emit(reading(1)));
    expect(result).toBe(359);
    act(() => emit(reading(5)));
    expect(result).toBe(5);
    // Losing calibration drops back to the dot.
    act(() => emit(reading(45, 0)));
    expect(result).toBeNull();

    act(() => tree.update(<Probe enabled={false} />));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(result).toBeNull();
  });

  it('says when the compass reports itself uncalibrated, and only then', async () => {
    let state!: CompassState;
    function CompassProbe({ enabled }: { enabled: boolean }) {
      state = useCompass(enabled);
      return null;
    }
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<CompassProbe enabled />);
    });
    await flush();
    // No reading yet (or no compass at all): no hint.
    expect(state).toEqual({ heading: null, uncalibrated: false, magnetic: false });
    act(() => emit(reading(45, 0)));
    expect(state).toEqual({ heading: null, uncalibrated: true, magnetic: false });
    act(() => emit(reading(45, 2)));
    expect(state).toEqual({ heading: 45, uncalibrated: false, magnetic: false });
    act(() => tree.update(<CompassProbe enabled={false} />));
    expect(state).toEqual({ heading: null, uncalibrated: false, magnetic: false });
  });
  it('says when the heading is from magnetic north, and moves to true north when the OS has it', async () => {
    let state!: CompassState;
    function CompassProbe() {
      state = useCompass(true);
      return null;
    }
    act(() => {
      TestRenderer.create(<CompassProbe />);
    });
    await flush();
    act(() => emit({ trueHeading: -1, magHeading: 40, accuracy: 3 }));
    expect(state).toEqual({ heading: 40, uncalibrated: false, magnetic: true });
    // True north arrives within the jitter step: still a new answer.
    act(() => emit({ trueHeading: 41, magHeading: 40, accuracy: 3 }));
    expect(state).toEqual({ heading: 41, uncalibrated: false, magnetic: false });
  });
});
