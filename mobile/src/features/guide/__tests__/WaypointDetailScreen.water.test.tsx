/**
 * The waypoint screen's heading on water: one recorded as not drinkable says so
 * under the name, with room to wrap. Everything below the heading is mocked out.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { wrapProblem } from '../../../test-helpers/room-to-wrap';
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
    {
      id: 'w_hut',
      name: 'Parawai Lodge',
      type: 'hut',
      lat: 0,
      lon: 0.25,
      totalDistance: 27,
      recordedWater: { supply: 'tap', treatment: 'boil' },
    },
    {
      id: 'w_flat',
      name: 'Buenba Flat',
      type: 'campsite',
      lat: 0,
      lon: 0.27,
      totalDistance: 29,
      recordedWater: { supply: 'creek', doubtBeside: [{ text: 'drops', from: 'Buenba Creek' }] },
    },
    {
      id: 'w_tank',
      name: 'South Selwyn',
      type: 'water-tank',
      lat: 0,
      lon: 0.3,
      totalDistance: 33,
      waterRecord: { status: 'doubtful', note: 'sometimes empty', from: 'East Riley Rd' },
    },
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
jest.mock('../../plan/StopContextCard', () => ({ StopContextCard: () => null }));
jest.mock('../../plan/StopEditor', () => ({ StopEditor: () => null }));
jest.mock('../TripCard', () => ({ TripCard: () => null }));

/** Why each print of `line` on the waypoint's screen could lose words; empty when it is not there. */
function printed(waypointId: string, line: string): (string | null)[] {
  mockWaypointId = waypointId;
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<WaypointDetailScreen />);
  });
  const found = tree.root
    .findAllByType('Text' as never)
    .filter((n) => n.props.children === line)
    .map(wrapProblem);
  act(() => tree.unmount());
  return found;
}

it('says so of water recorded as not drinkable, and only of that', () => {
  expect(printed('w_foul', 'Recorded as not drinkable')).toEqual([null]);
  expect(printed('w_tap', 'Recorded as not drinkable')).toEqual([]);
});

it("says what is recorded of the place's own water, and whose record it is", () => {
  const hut = 'Water recorded here (tap, untreated, boiling advised)';
  expect(printed('w_hut', hut)).toEqual([null]);
  expect(
    printed(
      'w_tank',
      'Recorded as seasonal, variable or unreliable: “sometimes empty” (said of East Riley Rd)',
    ),
  ).toEqual([null]);
  expect(printed('w_tap', hut)).toEqual([]);
  expect(
    printed(
      'w_flat',
      'Water recorded here (creek). Recorded as seasonal, variable or unreliable: “drops” (said of Buenba Creek)',
    ),
  ).toEqual([null]);
});
