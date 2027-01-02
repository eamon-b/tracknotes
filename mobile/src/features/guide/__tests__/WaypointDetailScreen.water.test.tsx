/**
 * The waypoint screen's heading on water: one recorded as not drinkable says so
 * where the type is printed. Everything below the heading is mocked out.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import WaypointDetailScreen from '../../../../app/guide/[trailId]/waypoint/[waypointId]';

let mockWaypointId = 'w_foul';
const mockTrail = {
  config: { id: 'great_north_walk', name: 'Great North Walk' },
  track: {
    totalDistance: 50,
    points: [
      { lat: 0, lon: 0, ele: 0, dist: 0 },
      { lat: 0, lon: 0.45, ele: 0, dist: 50 },
    ],
  },
  alternates: [],
  sideTrips: [],
  pois: [],
  waypoints: [
    {
      id: 'w_foul',
      name: 'Drinking water',
      type: 'water',
      lat: 0,
      lon: 0.1,
      totalDistance: 11,
      waterRecord: { status: 'not-drinkable', note: 'Tagged as not drinkable.' },
    },
    { id: 'w_tap', name: 'Tap', type: 'water', lat: 0, lon: 0.2, totalDistance: 22 },
  ],
};

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ trailId: 'great_north_walk', waypointId: mockWaypointId }),
  useRouter: () => ({ push: jest.fn(), dismissTo: jest.fn() }),
  Stack: { Screen: () => null },
}));
jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));
jest.mock('../GuideContext', () => ({
  useGuide: () => ({
    trailId: 'great_north_walk',
    direction: 'default',
    trail: mockTrail,
    baseTrail: mockTrail,
  }),
}));
jest.mock('../GuidePositionContext', () => ({
  useGuidePositionContext: () => ({ currentKm: null, position: null, status: 'no-permission' }),
}));
jest.mock('../../../db/database', () => ({ getDatabase: () => new Promise(() => {}) }));
jest.mock('../../comments/CommentsSection', () => ({ CommentsSection: () => null }));
jest.mock('../../plan/PlanGlanceSheet', () => ({ PlanGlanceSheet: () => null }));
jest.mock('../../plan/StopEditor', () => ({ StopEditor: () => null }));
jest.mock('../TripCard', () => ({ TripCard: () => null }));

function headings(waypointId: string): unknown[] {
  mockWaypointId = waypointId;
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<WaypointDetailScreen />);
  });
  const printed = tree.root.findAllByType('Text' as never).map((n) => n.props.children);
  act(() => tree.unmount());
  return printed;
}

it('says so of water recorded as not drinkable, and only of that', () => {
  expect(headings('w_foul')).toContain('Water source, recorded as not drinkable');
  expect(headings('w_tap')).toContain('Water source');
});
