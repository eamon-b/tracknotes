/**
 * The import review screen's Save, for a `.tracknotes.json` that carries a
 * plan: the plan is added beside any the phone has as another named plan
 * (#400), so nothing is asked, and a second tap while the save is under way
 * must not start a second save.
 */

import React from 'react';
import { Alert, Text } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import type { PlanDocument } from '@lib/plan-types';
import ImportScreen from '../import';
import { importGpxFromUri, saveImport } from '../../src/features/import/import-gpx';
import { backfillImportElevation } from '../../src/features/import/elevation-backfill-flow';
import { saveImportedPlan } from '../../src/features/import/import-plan';

jest.mock('../../src/theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));

const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({
    uri: 'file:///trail.tracknotes.json',
    fileName: 'trail.tracknotes.json',
  }),
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn() }),
}));

jest.mock('../../src/navigation/KeyboardAwareScrollView', () => {
  const { View } = jest.requireActual('react-native');
  return { KeyboardAwareScrollView: View };
});

jest.mock('../../src/features/import/import-gpx', () => ({
  importGpxFromUri: jest.fn(),
  saveImport: jest.fn(),
}));

jest.mock('../../src/features/import/import-plan', () => ({
  saveImportedPlan: jest.fn(),
}));

jest.mock('../../src/features/import/elevation-backfill-flow', () => ({
  backfillImportElevation: jest.fn(),
  elevationRequestEstimate: () => 1,
}));

const TRAIL_ID = 'u_abc123';

const PLAN: PlanDocument = {
  id: 'web-plan',
  trailId: TRAIL_ID,
  name: 'Easter trip',
  direction: 'NOBO',
  startDate: '2026-04-03',
  stops: [{ km: 0.5, name: 'Camp', nights: 1 }],
  updatedAt: '2026-03-01T10:00:00.000Z',
  version: 1,
};

const IMPORTED = {
  trail: {
    config: { id: TRAIL_ID, name: 'Weekend Loop' },
    track: { points: [], totalDistance: 0.85, totalAscent: 30, totalDescent: 0 },
    waypoints: [],
  },
  report: {
    trailId: TRAIL_ID,
    name: 'Weekend Loop',
    pointCount: 2,
    waypointCount: 0,
    totalDistanceKm: 0.85,
    totalAscentM: 30,
    totalDescentM: 0,
    hasElevation: true,
    poiCount: 0,
    simplified: false,
    warnings: [],
  },
  plan: PLAN,
  suggestedName: 'Weekend Loop',
};

let mounted: ReactTestRenderer | null = null;

beforeEach(() => {
  jest.clearAllMocks();
  (importGpxFromUri as jest.Mock).mockResolvedValue(IMPORTED);
  (saveImport as jest.Mock).mockResolvedValue(TRAIL_ID);
  (saveImportedPlan as jest.Mock).mockResolvedValue(PLAN);
});

afterEach(() => {
  const tree = mounted;
  mounted = null;
  if (tree) act(() => tree.unmount());
});

async function render(): Promise<ReactTestRenderer> {
  await act(async () => {
    mounted = TestRenderer.create(<ImportScreen />);
  });
  return mounted!;
}

/** Press "Save guide" (as `onPress` would; the promise is the screen's own). */
function pressSave(tree: ReactTestRenderer): void {
  const [button] = tree.root.findAll(
    (n) => n.props.accessibilityLabel === 'Save guide' && typeof n.props.onPress === 'function',
  );
  if (!button) throw new Error('no Save guide button');
  (button.props.onPress as () => void)();
}

describe('ImportScreen — Save with a plan', () => {
  it('starts one save, however many times Save is tapped while it is under way', async () => {
    let resolveSave: (id: string) => void = () => {};
    (saveImport as jest.Mock).mockReturnValue(
      new Promise<string>((resolve) => {
        resolveSave = resolve;
      }),
    );
    const tree = await render();

    await act(async () => {
      pressSave(tree);
      pressSave(tree);
    });
    await act(async () => {
      resolveSave(TRAIL_ID);
    });

    expect(saveImport).toHaveBeenCalledTimes(1);
    expect(saveImportedPlan).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledTimes(1);
  });

  it('adds the file’s plan beside any the phone has, without asking (#400)', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const tree = await render();

    await act(async () => {
      pressSave(tree);
    });

    expect(alert).not.toHaveBeenCalled();
    expect(saveImport).toHaveBeenCalledTimes(1);
    expect(saveImportedPlan).toHaveBeenCalledWith(PLAN, TRAIL_ID, 'Weekend Loop');
    alert.mockRestore();
  });

  it('says so when the guide was saved but its plan was not', async () => {
    (saveImportedPlan as jest.Mock).mockResolvedValue(null);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const tree = await render();

    await act(async () => {
      pressSave(tree);
    });

    expect(alert).toHaveBeenCalledWith('The plan wasn’t imported', expect.any(String));
    expect(mockReplace).toHaveBeenCalledTimes(1);
    alert.mockRestore();
  });
});

const allText = (tree: ReactTestRenderer): string =>
  tree.root
    .findAllByType(Text)
    .map((n) => [n.props.children].flat().filter(Boolean).join(''))
    .join('\n');

describe('ImportScreen — a guide already on the phone', () => {
  it('says Save updates it', async () => {
    expect(allText(await render())).not.toContain('already on this phone');
    act(() => mounted!.unmount());

    (importGpxFromUri as jest.Mock).mockResolvedValue({
      ...IMPORTED,
      report: { ...IMPORTED.report, hasElevation: false },
      existing: { name: 'Weekend Loop', hasElevation: true },
    });
    const text = allText(await render());
    expect(text).toContain('This guide is already on this phone. Saving updates it');
    expect(text).toContain('saving without fetching one removes it');
  });
});

describe('ImportScreen — a save that fails', () => {
  it('keeps the review and the typed name, and can save again', async () => {
    (saveImport as jest.Mock).mockRejectedValueOnce(new Error('No space left on device'));
    const tree = await render();
    const nameField = () =>
      tree.root.find(
        (n) =>
          n.props.accessibilityLabel === 'Guide name' && typeof n.props.onChangeText === 'function',
      );
    act(() => nameField().props.onChangeText('Easter loop'));

    await act(async () => pressSave(tree));
    expect(allText(tree)).toContain('Couldn’t save this guide: No space left on device');
    expect(nameField().props.value).toBe('Easter loop');
    expect(mockReplace).not.toHaveBeenCalled();

    await act(async () => pressSave(tree));
    expect(saveImport).toHaveBeenLastCalledWith(IMPORTED, 'Easter loop');
    expect(mockReplace).toHaveBeenCalledTimes(1);
  });
});

describe('ImportScreen — a slow elevation lookup', () => {
  it('can be stopped, and the guide saved without it', async () => {
    const noElevation = { ...IMPORTED, report: { ...IMPORTED.report, hasElevation: false } };
    (importGpxFromUri as jest.Mock).mockResolvedValue(noElevation);
    let signal!: AbortSignal;
    // A service that never answers: settles only when aborted, as fetch does.
    (backfillImportElevation as jest.Mock).mockImplementation(
      (_imported, options) =>
        new Promise((_resolve, reject) => {
          signal = options.signal;
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const tree = await render();
    const press = (label: string) =>
      act(async () => {
        tree.root
          .find(
            (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
          )
          .props.onPress();
      });
    const saveDisabled = () =>
      tree.root.find(
        (n) => n.props.accessibilityLabel === 'Save guide' && typeof n.props.onPress === 'function',
      ).props.disabled;

    await press('Fetch elevation');
    expect(saveDisabled()).toBe(true);

    await press('Stop fetching elevation');
    expect(signal.aborted).toBe(true);
    expect(saveDisabled()).toBe(false);
    expect(allText(tree)).not.toContain('aborted');

    await press('Save guide');
    expect(saveImport).toHaveBeenCalledWith(noElevation, 'Weekend Loop');
  });
});
