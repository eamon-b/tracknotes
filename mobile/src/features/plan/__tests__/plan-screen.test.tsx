/**
 * The Plan screen over the real plans store and an in-memory database: what it
 * does with a stop taken out by mistake, a stop at a place that is not
 * somewhere to sleep, a suggestion while GPS fixes keep arriving, and a name or
 * note still being typed when another plan is opened.
 */

import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { Alert, Text } from 'react-native';
import { newPlan, setNights, setStopBooked, setStopNote, toggleStop } from '@lib/plan-editor';
import { createMigratedTestDb } from '../../../db/__tests__/test-helpers';
import { getDatabase } from '../../../db/database';
import { usePlansStore } from '../../../state/plans-store';
import type { TrailJson } from '../../../services/trail-assets';
import { DRAFT_COMMIT_DELAY_MS } from '../use-draft-field';
import PlanScreen from '../../../../app/guide/[trailId]/plan';

jest.mock('../../../db/database', () => ({ getDatabase: jest.fn() }));
let mockIds = 0;
jest.mock('../../../api/uuid', () => ({ uuidv4: () => `plan-${++mockIds}` }));
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ trailId: 'syn' }),
  useRouter: () => ({ push: jest.fn() }),
  Stack: { Screen: () => null },
}));
jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));
jest.mock('../../guide/ShowOnMap', () => ({
  useShowOnMap: () => jest.fn(),
  ShowOnMapIconButton: () => null,
}));

/** 100 km, flat: camps at 5, 20, 40, 60 and 80, and a road crossing at 30. */
const mockTrail = {
  config: { id: 'syn', name: 'Syn' },
  track: {
    totalDistance: 100,
    points: Array.from({ length: 101 }, (_, i) => ({ lat: 0, lon: i * 0.009, ele: 100, dist: i })),
  },
  waypoints: [
    ['w_c0', 'Camp 0', 'campsite', 5],
    ['w_c1', 'Camp A', 'campsite', 20],
    ['w_rd', 'Road crossing', 'road-crossing', 30],
    ['w_c2', 'Camp B', 'campsite', 40],
    ['w_c3', 'Camp C', 'campsite', 60],
    ['w_c4', 'Camp D', 'campsite', 80],
  ].map(([id, name, type, km]) => ({
    id,
    name,
    type,
    lat: 0,
    lon: (km as number) * 0.009,
    totalDistance: km,
    trackIndex: km,
  })),
} as unknown as TrailJson;

jest.mock('../../guide/GuideContext', () => ({
  useGuide: () => ({
    trailId: 'syn',
    direction: 'default',
    trail: mockTrail,
    baseTrail: mockTrail,
    dataUpdatedAt: null,
    dataVersion: 0,
  }),
}));

let mockKm: number | null = null;
jest.mock('../../guide/GuidePositionContext', () => ({
  useGuidePositionContext: () => ({
    status: mockKm === null ? 'no-permission' : 'fix',
    currentKm: mockKm,
    position: mockKm === null ? null : { lat: 0, lon: mockKm * 0.009 },
    isTracking: mockKm !== null,
    start: jest.fn(),
  }),
}));

const store = () => usePlansStore.getState();
const stops = () => (store().byTrail.syn?.stops ?? []).map((s) => s.name);
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

let tree: ReactTestRenderer;
async function render() {
  act(() => {
    tree = TestRenderer.create(<PlanScreen />);
  });
  await settle();
}
const texts = () => tree.root.findAllByType(Text).map((t) => [t.props.children].flat().join(''));
const find = (label: string) =>
  tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  );
async function press(label: string) {
  act(() => (find(label)[0].props.onPress as () => void)());
  await settle();
}

const CAMP_A = { id: 'w_c1', km: 20, name: 'Camp A' };

beforeEach(async () => {
  mockKm = null;
  (getDatabase as jest.Mock).mockResolvedValue(await createMigratedTestDb());
  usePlansStore.setState({ byTrail: {}, plansByTrail: {}, lastError: {} });
});
afterEach(() => act(() => tree.unmount()));

describe('undo', () => {
  it('puts back a stop taken out by mistake, with its nights, note and booking', async () => {
    const key = { waypointId: 'w_c1', km: 20 };
    await store().apply('syn', (p) =>
      setStopBooked(
        setStopNote(setNights(toggleStop(p, CAMP_A), key, 3), key, 'Ask Jo'),
        key,
        true,
      ),
    );
    const before = store().byTrail.syn!.stops;
    await render();
    await press('Camp A');
    expect(stops()).toEqual([]);

    expect(texts()).toContain('Took out Camp A: 3 nights, booked, its note');
    await press('Undo');
    expect(store().byTrail.syn!.stops).toEqual(before);
    expect(find('Undo')).toHaveLength(0);
  });

  it('is not offered for a plain stop, which a second tap puts back as it was', async () => {
    await store().apply('syn', (p) => toggleStop(p, CAMP_A));
    await render();
    await press('Camp A');
    expect(stops()).toEqual([]);
    expect(find('Undo')).toHaveLength(0);
  });

  it('goes once the stops have been edited again', async () => {
    const key = { waypointId: 'w_c1', km: 20 };
    await store().apply('syn', (p) => setNights(toggleStop(p, CAMP_A), key, 3));
    await render();
    await press('Camp A');
    expect(find('Undo').length).toBeGreaterThan(0);
    await press('Camp B');
    expect(find('Undo')).toHaveLength(0);
  });

  it('puts back the stops a suggestion replaced', async () => {
    await store().apply('syn', (p) =>
      toggleStop(toggleStop(p, { id: 'w_c0', km: 5, name: 'Camp 0' }), {
        id: 'w_rd',
        km: 30,
        name: 'Road crossing',
      }),
    );
    mockKm = 1;
    await render();
    await press('Plan the next few days');
    await press('Suggest plans');
    await press('Use option 1');
    expect(stops()).not.toContain('Road crossing');
    await press('Undo');
    expect(stops()).toEqual(['Camp 0', 'Road crossing']);
  });
});

describe('the Stops list', () => {
  it('keeps a stop that is not a place to sleep, without “All waypoints”', async () => {
    await store().apply('syn', (p) => toggleStop(p, { id: 'w_rd', km: 30, name: 'Road crossing' }));
    await render();
    expect(find('Road crossing')).not.toHaveLength(0);
    // Unticked, it stays for this visit, so the tap can be taken back.
    await press('Road crossing');
    expect(stops()).toEqual([]);
    expect(find('Road crossing')).not.toHaveLength(0);
  });
});

describe('the day cards', () => {
  it('carry the booking and note of the stop each day ends at', async () => {
    const key = { waypointId: 'w_c1', km: 20 };
    await store().apply('syn', (p) =>
      setStopBooked(setStopNote(toggleStop(p, CAMP_A), key, 'Ask Jo'), key, true),
    );
    await render();
    expect(texts()).toContain('✓ Booked');
    expect(texts()).toContain('Ask Jo');
  });
});

describe('for a screen reader', () => {
  it('a place says its walk, and the settings row what is set', async () => {
    await store().apply('syn', (p) => toggleStop(p, CAMP_A));
    await render();
    expect(find('Camp B')[0].props.accessibilityHint).toBe('Leg of 20.0 km, 0 m up, 0 m down');
    expect(
      find(
        'Plan settings: Syn, No start date, Average pace, 8 hours a day, Whole trail, Start → End',
      ),
    ).not.toHaveLength(0);
  });
});

describe('suggested days', () => {
  it('stay on screen as GPS fixes arrive, and say where they start', async () => {
    mockKm = 1;
    await render();
    await press('Plan the next few days');
    await press('Suggest plans');
    expect(find('Use option 1')).not.toHaveLength(0);

    mockKm = 1.3;
    act(() => tree.update(<PlanScreen />));
    expect(find('Use option 1')).not.toHaveLength(0);
    expect(texts()).toContain('Worked out from 1.0 km along the route.');
  });
});

describe('text still being typed when the plan shown changes', () => {
  const type = (label: string, text: string) =>
    act(() => {
      const [field] = tree.root.findAll(
        (n) => n.props.accessibilityLabel === label && typeof n.props.onChangeText === 'function',
      );
      (field.props.onChangeText as (t: string) => void)(text);
    });
  /** Long enough for a commit still waiting to have run. */
  const pause = () =>
    act(async () => void (await new Promise((r) => setTimeout(r, DRAFT_COMMIT_DELAY_MS + 50))));
  /** Every plan's name by id, as stored. */
  const names = () =>
    Object.fromEntries((store().plansByTrail.syn ?? []).map((p) => [p.id, p.name]));
  const add = (id: string, name: string) =>
    store().addPlan('syn', newPlan('syn', name, 'NOBO', { idFactory: () => id }));

  /** Two plans, `a` shown, with the settings sheet open. */
  async function open(nameA: string, nameB: string) {
    await add('b', nameB);
    await add('a', nameA);
    await render();
    const summary = tree.root.findAll(
      (n) =>
        String(n.props.accessibilityLabel).startsWith('Plan settings: ') &&
        typeof n.props.onPress === 'function',
    );
    act(() => (summary[0].props.onPress as () => void)());
    await settle();
  }

  it('a rename is kept by the plan it was typed in when another is opened', async () => {
    await open('Alpha', 'Beta');
    type('Plan name', 'Winter');
    await press('Open Beta');
    await pause();
    expect(store().byTrail.syn?.id).toBe('b');
    expect(names()).toEqual({ a: 'Winter', b: 'Beta' });
  });

  it('a rename does not go to a plan of the same name', async () => {
    await open('Alpha', 'Alpha');
    type('Plan name', 'Winter');
    await press('Open Alpha');
    await pause();
    expect(store().byTrail.syn?.id).toBe('b');
    expect(names()).toEqual({ a: 'Winter', b: 'Alpha' });
    // The field shows the plan opened, not what was typed for the other.
    const field = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Plan name' && 'value' in n.props,
    )[0];
    expect(field.props.value).toBe('Alpha');
  });

  it('a rename is kept when a new plan is made', async () => {
    await open('Alpha', 'Beta');
    type('Plan name', 'Winter');
    await press('New plan');
    await pause();
    expect(names()).toMatchObject({ a: 'Winter', b: 'Beta' });
    expect(store().byTrail.syn?.name).toBe('Syn');
  });

  it('a rename is kept by the plan duplicated, and the copy is named after it', async () => {
    await open('Alpha', 'Beta');
    type('Plan name', 'Winter');
    await press('Duplicate');
    await pause();
    expect(names()).toMatchObject({ a: 'Winter', b: 'Beta' });
    expect(store().byTrail.syn?.name).toBe('Winter (copy)');
  });

  it('a rename does not go to the plan shown after a delete', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      buttons?.find((b) => b.text === 'Delete')?.onPress?.();
    });
    await open('Alpha', 'Alpha');
    type('Plan name', 'Winter');
    await press('Delete');
    await pause();
    alert.mockRestore();
    expect(names()).toEqual({ b: 'Alpha' });
  });

  it('a stop’s note is kept by the plan it was typed in', async () => {
    await open('Alpha', 'Beta');
    await act(async () => {
      await store().switchPlan('syn', 'b');
      await store().apply('syn', (p) => toggleStop(p, CAMP_A));
      await store().switchPlan('syn', 'a');
      await store().apply('syn', (p) => toggleStop(p, CAMP_A));
    });
    type('Stop note', 'Ask Jo');
    await press('Open Beta');
    await pause();
    const notes = (store().plansByTrail.syn ?? []).map((p) => [p.id, p.stops[0].note]);
    expect(Object.fromEntries(notes)).toEqual({ a: 'Ask Jo', b: undefined });
  });
});
