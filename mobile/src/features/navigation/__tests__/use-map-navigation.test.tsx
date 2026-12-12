/**
 * useMapNavigation over a fake guide: back to the trail while off it, a
 * go-to target with its climb from the trail's heights, the measure tool,
 * follow mode dropping on a pan or a lost fix, and the screen kept awake only
 * while following.
 */

import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useMapNavigation, type MapNavigation } from '../use-map-navigation';

const mockTrail = {
  track: {
    points: [
      { lat: 0, lon: 0, ele: 100, dist: 0 },
      { lat: 0, lon: 0.01, ele: 200, dist: 1.11 },
      { lat: 0, lon: 0.02, ele: 300, dist: 2.22 },
    ],
  },
};
let mockPosition: Record<string, unknown> = {};
jest.mock('../../guide/GuideContext', () => ({ useGuide: () => ({ trail: mockTrail }) }));
jest.mock('../../guide/GuidePositionContext', () => ({
  useGuidePositionContext: () => mockPosition,
}));
jest.mock('../../../state/settings-store', () => ({
  useSettingsStore: (sel: (s: unknown) => unknown) => sel({ units: 'km' }),
}));

function setPosition(p: Partial<Record<string, unknown>>) {
  mockPosition = {
    position: null,
    accuracy: 5,
    status: 'fix',
    currentKm: null,
    fixTimestamp: Date.now(),
    lastOnTrail: null,
    ...p,
  };
}

describe('useMapNavigation', () => {
  let nav!: MapNavigation;
  function Probe() {
    nav = useMapNavigation();
    return null;
  }
  let tree!: ReactTestRenderer;
  const render = () => act(() => tree.update(<Probe />));
  beforeEach(() => {
    jest.clearAllMocks();
    setPosition({});
    act(() => {
      tree = TestRenderer.create(<Probe />);
    });
  });

  it('points back to the trail and to where the hiker left it, off trail only', () => {
    setPosition({
      position: { lat: 0.002, lon: 0.005 },
      status: 'off-trail',
      currentKm: 0.555,
      lastOnTrail: { lat: 0, lon: 0.001 },
    });
    render();
    expect(nav.readouts.toTrail?.bearingDeg).toBeCloseTo(180, 0);
    expect(nav.readouts.toTrail?.distanceM).toBeCloseTo(222, -1);
    expect(nav.readouts.toLeft).not.toBeNull();
    expect(nav.overlay.features.map((f) => f.properties?.kind)).toEqual(
      expect.arrayContaining(['to-trail', 'to-left']),
    );

    setPosition({ position: { lat: 0, lon: 0.005 }, status: 'fix', currentKm: 0.555 });
    render();
    expect(nav.readouts.toTrail).toBeNull();
    expect(nav.readouts.toLeft).toBeNull();
  });

  it('measures a go-to target, its climb from the trail’s height at the hiker', () => {
    setPosition({ position: { lat: 0, lon: 0.01 }, currentKm: 1.11 });
    render();
    act(() => nav.setTarget({ name: 'Hut', lat: 0, lon: 0.02, elevation: 450 }));
    expect(nav.readouts.goto).toMatchObject({ name: 'Hut', climbM: 250 });
    expect(nav.readouts.goto?.bearingDeg).toBeCloseTo(90, 3);
    act(() => nav.setTarget(null));
    expect(nav.readouts.goto).toBeNull();
  });

  it('measures between two taps and starts again on a third', () => {
    act(() => nav.startMeasuring());
    act(() => nav.onMeasureTap(0, 0));
    expect(nav.readouts.measure).toBeNull();
    act(() => nav.onMeasureTap(0.01, 0));
    expect(nav.readouts.measure?.bearingDeg).toBeCloseTo(0, 6);
    act(() => nav.onMeasureTap(1, 1));
    expect(nav.measurePointCount).toBe(1);
    act(() => nav.stopMeasuring());
    expect(nav.measuring).toBe(false);
  });

  it('follows until the hiker pans, and keeps the screen on only meanwhile', () => {
    setPosition({ position: { lat: 0, lon: 0 } });
    render();
    act(() => nav.cycleMapMode());
    expect(nav.mapMode).toBe('follow');
    expect(activateKeepAwakeAsync).toHaveBeenCalledTimes(1);
    act(() => nav.cycleMapMode());
    expect(nav.mapMode).toBe('heading-up');
    act(() => nav.onUserPan());
    expect(nav.mapMode).toBe('free');
    expect(deactivateKeepAwake).toHaveBeenCalled();
  });

  it('drops follow when the fix goes', () => {
    setPosition({ position: { lat: 0, lon: 0 } });
    render();
    act(() => nav.cycleMapMode());
    setPosition({ position: null });
    render();
    expect(nav.mapMode).toBe('free');
  });
});
