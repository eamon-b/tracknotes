/**
 * What the app opens on, through the real Expo Router and the real root layout,
 * `+native-intent` and `+not-found`: a cold start from a link or a file, a file
 * opened while the app runs, a link that leads nowhere, and a screen that
 * crashes. The screens themselves are stand-ins.
 */

import React, { useEffect } from 'react';
import { Text } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { ExpoRoot, router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { inMemoryContext } from 'expo-router/build/testing-library/context-stubs';
import * as RootLayoutModule from '../_layout';
import * as NativeIntent from '../+native-intent';
import * as NotFound from '../+not-found';
import { forgetLaunchUrl, useIncomingFile } from '../../src/features/import/incoming-file';

let mockUrl: string | null = null;
let mockUrlListener: ((event: { url: string }) => void) | null = null;
jest.mock('expo-linking', () => ({
  getLinkingURL: () => mockUrl,
  getInitialURL: async () => mockUrl,
  createURL: (path: string) => `tracknotes://${path}`,
  unwrapDevLaunchURL: (url: string) => url,
  addEventListener: (_type: string, listener: (event: { url: string }) => void) => {
    mockUrlListener = listener;
    return { remove: jest.fn() };
  },
}));

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default,
);

// The layout's launch work, none of it about navigation.
jest.mock('../../src/features/import/incoming-file', () => ({
  useIncomingFile: jest.fn(),
  forgetLaunchUrl: jest.fn(),
}));
jest.mock('expo-file-system', () => ({
  File: class {
    uri = 'file:///cache/incoming.gpx';
    text = async () => '<gpx/>';
    writeSync = () => undefined;
  },
  Directory: class {
    exists = false;
    create = () => undefined;
  },
  Paths: { cache: 'file:///cache' },
}));
jest.mock('../../src/features/import/import-gpx', () => ({
  pickGpxFile: jest.fn(),
  detectImportFormat: () => 'gpx',
}));
jest.mock('../../src/sync/plan-sync', () => ({
  registerPlanSync: jest.fn(),
  unregisterPlanSync: jest.fn(),
}));
jest.mock('../../src/hooks/useTrailDataUpdates', () => ({ useTrailDataUpdates: jest.fn() }));
jest.mock('../../src/features/breadcrumb/breadcrumb-recorder', () => ({
  restoreBreadcrumbsOnLaunch: jest.fn(async () => undefined),
}));

let guideCrashes = false;
const importMounted = jest.fn();

function screen(name: string) {
  return function Screen() {
    return <Text>{name}</Text>;
  };
}

let importCrashes = false;

function ImportScreen() {
  if (importCrashes) throw new Error('This file breaks the review');
  useEffect(() => {
    importMounted();
  }, []);
  return <Text>IMPORT</Text>;
}

function GuideScreen() {
  if (guideCrashes) throw new Error('Cannot read property "km" of undefined');
  return <Text>GUIDE</Text>;
}

const context = () =>
  inMemoryContext({
    _layout: RootLayoutModule,
    '+native-intent': NativeIntent,
    '+not-found': NotFound,
    index: screen('HOME'),
    import: ImportScreen,
    settings: screen('SETTINGS'),
    'my-shared-routes': screen('MY-ROUTES'),
    breadcrumbs: screen('BREADCRUMBS'),
    'community-route': screen('COMMUNITY'),
    'share-route': screen('SHARE'),
    'plan/[shareId]': screen('PLAN'),
    'guide/[trailId]': GuideScreen,
  } as never);

let mounted: ReactTestRenderer | null = null;

async function launch(url: string | null): Promise<ReactTestRenderer> {
  mockUrl = url;
  await act(async () => {
    mounted = TestRenderer.create(<ExpoRoot context={context()} />);
  });
  return mounted!;
}

const texts = (tree: ReactTestRenderer): string[] =>
  tree.root.findAllByType(Text).map((n) => String(n.props.children));

async function press(tree: ReactTestRenderer, label: string): Promise<void> {
  const button = tree.root
    .findAll((n) => n.props.accessibilityRole === 'button' && typeof n.props.onPress === 'function')
    .find((n) => n.findAllByType(Text).some((t) => t.props.children === label));
  if (!button) throw new Error(`no "${label}" button`);
  await act(async () => {
    (button.props.onPress as () => void)();
  });
}

beforeEach(() => {
  guideCrashes = false;
  importCrashes = false;
  jest.clearAllMocks();
});

afterEach(async () => {
  const tree = mounted;
  mounted = null;
  if (tree) await act(async () => tree.unmount());
});

const FILE = 'content://com.android.providers.downloads.documents/document/msf%3A123';

describe('a file opened from another app', () => {
  it('starts the app on My Guides with the import hook running', async () => {
    const tree = await launch(FILE);
    expect(texts(tree)).toContain('HOME');
    expect(useIncomingFile).toHaveBeenCalled();
  });

  it('leaves a running app on its screen, with the import review over it', async () => {
    const tree = await launch(null);
    await act(async () => mockUrlListener?.({ url: FILE }));
    expect(router.canGoBack()).toBe(false);

    await act(async () => router.push('/import'));
    await act(async () => router.back());
    expect(texts(tree)).toContain('HOME');
    expect(router.canGoBack()).toBe(false);
  });
});

it('starts the import review afresh when it is replaced by the same file', async () => {
  // What `useIncomingFile` does for a file opened again over its own review:
  // the staged copy has the same path, so the params do not change.
  const route = { pathname: '/import', params: { uri: 'file:///cache/incoming.gpx' } } as const;
  await launch(null);
  await act(async () => router.push(route));
  await act(async () => router.replace(route));
  expect(importMounted).toHaveBeenCalledTimes(2);
});

describe('a link that starts the app', () => {
  it('has My Guides beneath a shared plan', async () => {
    const tree = await launch('https://tracknotes.info/shared-plan.html?s=abc123');
    expect(texts(tree)).toContain('PLAN');
    expect(router.canGoBack()).toBe(true);

    await act(async () => router.back());
    expect(texts(tree)).toContain('HOME');
    expect(texts(tree)).not.toContain('PLAN');
  });

  it('says so when it leads nowhere, with a way to My Guides', async () => {
    const tree = await launch('tracknotes://no-such-screen/1');
    expect(texts(tree)).toContain('This link doesn’t open anything');

    await press(tree, 'Go to My Guides');
    expect(texts(tree)).toContain('HOME');
    expect(texts(tree)).not.toContain('This link doesn’t open anything');
  });
});

it('puts light status bar icons over the light theme’s dark green header', async () => {
  const tree = await launch(null);
  expect(tree.root.findAllByType(StatusBar).map((bar) => bar.props.style)).toEqual(['light']);
});

describe('a screen that crashes', () => {
  beforeEach(() => {
    guideCrashes = true;
    // React logs every error a boundary catches.
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.mocked(console.error).mockRestore());

  it('is replaced by a way back to My Guides', async () => {
    const tree = await launch(null);
    await act(async () => router.push('/guide/aawt'));
    expect(texts(tree)).toContain('Something went wrong');
    expect(texts(tree)).toContain('Cannot read property "km" of undefined');

    await press(tree, 'Go to My Guides');
    expect(texts(tree)).toEqual(['HOME']);
  });

  it('is left behind when it is the review of the file that started the app', async () => {
    importCrashes = true;
    // The real hook: the way out remounts the layout, and with it this.
    const actual = jest.requireActual<typeof import('../../src/features/import/incoming-file')>(
      '../../src/features/import/incoming-file',
    );
    jest.mocked(useIncomingFile).mockImplementation(actual.useIncomingFile);
    jest.mocked(forgetLaunchUrl).mockImplementation(actual.forgetLaunchUrl);
    try {
      const tree = await launch(FILE);
      const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
      await settle();
      expect(texts(tree)).toContain('This file breaks the review');

      await press(tree, 'Go to My Guides');
      await settle();
      expect(texts(tree)).toEqual(['HOME']);
    } finally {
      jest.mocked(useIncomingFile).mockReset();
      jest.mocked(forgetLaunchUrl).mockReset();
    }
  });

  it('is left behind even when a link started the app on it', async () => {
    const tree = await launch('tracknotes://guide/aawt');
    expect(texts(tree)).toContain('Something went wrong');

    await press(tree, 'Go to My Guides');
    expect(texts(tree)).toEqual(['HOME']);
  });
});
