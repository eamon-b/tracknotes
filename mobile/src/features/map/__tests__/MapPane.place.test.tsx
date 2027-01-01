/**
 * "Map" on a list row and back: the list is left as it was while the map still
 * shows the place, and follows the map once it has been moved, by a finger or
 * by one of the map's own buttons. The native map is stood in for.
 */

import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { MapPane } from '../MapPane';
import type { ViewportBounds } from '../GuideMap';
import {
  GuideFocusProvider,
  useGuideFocus,
  useGuidePaneFocus,
  type GuideFocusValue,
} from '../../guide/GuideFocusContext';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }), isDark: false }),
  useReduceMotion: () => false,
}));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
const mockNoWater = new Map();
jest.mock('../../guide/use-water-status', () => ({ useWaterStatus: () => mockNoWater }));
jest.mock('../../../hooks/useIsOnline', () => ({ useIsOnline: () => true }));

/** A trail due east along the equator, a point every km. */
const mockPoints = Array.from({ length: 101 }, (_, km) => ({
  lat: 0,
  lon: km / 100,
  dist: km,
  ele: 100,
}));
const mockTrail = {
  config: { id: 'heysen', name: 'Heysen' },
  track: { totalDistance: 100, points: mockPoints, displayPoints: mockPoints },
  waypoints: [],
};
jest.mock('../../guide/GuideContext', () => ({
  useGuide: () => ({
    trailId: 'heysen',
    trail: mockTrail,
    baseTrail: mockTrail,
    direction: 'default',
  }),
}));
const mockPosition = {
  position: { lat: 0, lon: 0.8, accuracy: 5, timestamp: 0 },
  currentKm: 80,
  status: 'fix',
  start: jest.fn(),
};
jest.mock('../../guide/GuidePositionContext', () => ({
  useGuidePositionContext: () => mockPosition,
}));
const mockNav = {
  heading: null,
  mapMode: 'free',
  cycleMapMode: jest.fn(),
  onUserPan: jest.fn(),
  fixQuality: { stale: false, vague: false, text: null },
  overlay: null,
  measuring: false,
  landmark: { openTool: jest.fn() },
};
jest.mock('../../navigation/use-map-navigation', () => ({ useMapNavigation: () => mockNav }));
jest.mock('../../navigation/NavigationChrome', () => ({
  NavigationChrome: () => null,
  legDistance: () => '',
}));
jest.mock('../../navigation/NavToolsSheet', () => ({ NavToolsSheet: () => null }));

interface MapProps {
  onUserPan: () => void;
  onVisibleBoundsChange: (bounds: ViewportBounds) => void;
}
/** Given the map's props each time it renders. */
const mockMapRender = jest.fn<void, [MapProps]>();
const map = () => mockMapRender.mock.lastCall![0];
jest.mock('../GuideMap', () => {
  const { forwardRef, useImperativeHandle } = jest.requireActual<typeof React>('react');
  return {
    GuideMap: forwardRef((props: MapProps, ref) => {
      mockMapRender(props);
      useImperativeHandle(ref, () => ({
        showPoint: () => {},
        fitBounds: () => {},
        centerOnMe: () => {},
        recenter: () => {},
        northUp: () => {},
      }));
      return null;
    }),
  };
});

const applyToList = jest.fn();
let focus: GuideFocusValue;
function List() {
  useGuidePaneFocus('list', { apply: applyToList });
  const value = useGuideFocus();
  React.useEffect(() => {
    focus = value;
  });
  return null;
}

/** The camera at rest on a stretch of the trail. */
const restOn = (startKm: number, endKm: number) =>
  act(() => map().onVisibleBoundsChange({ sw: [startKm / 100, -0.1], ne: [endKm / 100, 0.1] }));

let tree: ReactTestRenderer;
beforeEach(() => {
  applyToList.mockClear();
  act(() => {
    tree = TestRenderer.create(
      <GuideFocusProvider initialPane="list" scheduler={(fn) => fn()}>
        <List />
        <MapPane />
      </GuideFocusProvider>,
    );
  });
  act(() => focus.showOnMap({ lat: 0, lon: 0.25 }));
  restOn(20, 30);
});
afterEach(() => act(() => tree.unmount()));

const press = (label: string) => {
  const [button] = tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  );
  act(() => (button.props.onPress as () => void)());
};

describe('going back to the list from a place on the map', () => {
  it('leaves the list alone while the map still shows the place', () => {
    act(() => focus.switchPane('list'));
    expect(applyToList).not.toHaveBeenCalled();
  });

  it('takes the list along once the map has been panned', () => {
    act(() => map().onUserPan());
    restOn(60, 70);
    act(() => focus.switchPane('list'));
    expect(applyToList).toHaveBeenCalledTimes(1);
  });

  it.each(['Centre on my location', 'Follow my location', 'Recenter map on the trail'])(
    'takes the list along after "%s"',
    (label) => {
      press(label);
      restOn(75, 85);
      act(() => focus.switchPane('list'));
      expect(applyToList).toHaveBeenCalledTimes(1);
    },
  );
});
