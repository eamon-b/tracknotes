/**
 * The receive-intent path: a launch URL in, a push onto the import review
 * screen out.
 *
 * The classification rule carries the weight here. It is the only thing
 * standing between "a file manager opened a GPX with us" and "expo-router was
 * about to handle a `tracknotes://` deep link and we stole it", and it has to
 * make that call from a string alone — so it is tested exhaustively while the
 * hook is tested for wiring.
 *
 * expo-file-system is mocked locally, as in import-gpx.test.ts: the global
 * jest.setup.js only stubs the legacy `readAsStringAsync` surface, not the
 * `File`/`Directory` classes this module uses.
 */

import React from 'react';
import { Alert, Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import {
  INCOMING_DIR,
  MAX_INCOMING_BYTES,
  REPEAT_DELIVERY_MS,
  classifyIncomingUrl,
  incomingImportRoute,
  stageIncomingFile,
  stagedFileName,
  useIncomingFile,
} from '../incoming-file';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockFiles: Record<string, string> = {};
/** Sizes a provider reports, by URI; absent = the provider does not say. */
const mockSizes: Record<string, number> = {};
const mockReads: string[] = [];
const mockDeleted: string[] = [];
const mockWritten: { uri: string; text: string }[] = [];
const mockDirectoryOps: string[] = [];
let mockDirectoryExists = false;

jest.mock('expo-file-system', () => {
  class MockFile {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      const joined = parts.map((p) => (typeof p === 'string' ? p : p.uri));
      this.uri =
        joined.length === 1
          ? joined[0]
          : `${joined[0].replace(/\/$/, '')}/${joined.slice(1).join('/')}`;
    }
    get size(): number | null {
      return mockSizes[this.uri] ?? null;
    }
    async text(): Promise<string> {
      mockReads.push(this.uri);
      const value = mockFiles[this.uri];
      if (value === undefined) throw new Error(`ENOENT: ${this.uri}`);
      return value;
    }
    delete(): void {
      mockDeleted.push(this.uri);
    }
    writeSync(text: string): void {
      mockWritten.push({ uri: this.uri, text });
      mockFiles[this.uri] = text;
    }
  }

  class MockDirectory {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((p) => (typeof p === 'string' ? p : p.uri)).join('/');
    }
    get exists(): boolean {
      return mockDirectoryExists;
    }
    delete(): void {
      mockDirectoryOps.push(`delete:${this.uri}`);
      mockDirectoryExists = false;
    }
    create(): void {
      mockDirectoryOps.push(`create:${this.uri}`);
      mockDirectoryExists = true;
    }
  }

  return {
    File: MockFile,
    Directory: MockDirectory,
    Paths: { cache: { uri: 'file:///cache' } },
  };
});

const mockPush = jest.fn();
const mockReplace = jest.fn();
let mockPathname = '/';
let mockNavigationState: { key: string } | undefined = { key: 'root' };

// One object, as expo-router's is: a new one per render would re-run the effect.
const mockRouter = { push: mockPush, replace: mockReplace };

jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  usePathname: () => mockPathname,
  useRootNavigationState: () => mockNavigationState,
}));

let mockUrl: string | null = null;
let mockUrlListener: ((event: { url: string }) => void) | null = null;
jest.mock('expo-linking', () => ({
  getInitialURL: async () => mockUrl,
  addEventListener: (_type: string, listener: (event: { url: string }) => void) => {
    mockUrlListener = listener;
    return { remove: jest.fn() };
  },
}));

const mockAlert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);

const HANDOFF = JSON.stringify({ format: 'tracknotes-trail', version: 1, trail: {} });
const GPX = '<?xml version="1.0"?><gpx/>';

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(mockFiles)) delete mockFiles[key];
  for (const key of Object.keys(mockSizes)) delete mockSizes[key];
  mockReads.length = 0;
  mockDeleted.length = 0;
  mockWritten.length = 0;
  mockDirectoryOps.length = 0;
  mockDirectoryExists = false;
  mockUrl = null;
  mockPathname = '/';
  mockNavigationState = { key: 'root' };
});

// ---------------------------------------------------------------------------

describe('classifyIncomingUrl', () => {
  it.each([
    ['file:///storage/emulated/0/Download/larapinta.gpx', 'larapinta.gpx'],
    ['content://com.android.providers.downloads/my%20walk.gpx', 'my walk.gpx'],
    ['file:///tmp/weekend.tracknotes.json', 'weekend.tracknotes.json'],
    ['FILE:///tmp/Trail.GPX', 'Trail.GPX'],
    ['file:///tmp/route.xml', 'route.xml'],
  ])('claims %s', (url, fileName) => {
    expect(classifyIncomingUrl(url)).toEqual({ uri: url.trim(), fileName });
  });

  it('claims an opaque content URI, since the OS already filtered by MIME type', () => {
    const url = 'content://com.android.providers.downloads.documents/document/msf%3A1000000123';
    expect(classifyIncomingUrl(url)).toEqual({ uri: url, fileName: 'msf:1000000123' });
  });

  it.each([
    ['a deep link', 'tracknotes://guide/bibbulmun-track'],
    ['a shared-plan link', 'tracknotes://plan/Ab3xYz'],
    ['a dev-client link', 'tracknotes://expo-development-client/?url=http%3A%2F%2F10.0.2.2%3A8081'],
    ['an https URL', 'https://example.com/trail.gpx'],
    ['a schemeless string', '/storage/emulated/0/walk.gpx'],
    ['an empty string', ''],
  ])('ignores %s', (_label, url) => {
    expect(classifyIncomingUrl(url)).toBeNull();
  });

  it.each([
    'file:///tmp/photo.jpg',
    'content://media/external/images/1/snap.png',
    'file:///a/b.pdf',
  ])("ignores another app's file type: %s", (url) => {
    expect(classifyIncomingUrl(url)).toBeNull();
  });

  it('ignores null and undefined', () => {
    expect(classifyIncomingUrl(null)).toBeNull();
    expect(classifyIncomingUrl(undefined)).toBeNull();
  });

  it('strips a query string before reading the name', () => {
    expect(classifyIncomingUrl('file:///tmp/walk.gpx?v=2')?.fileName).toBe('walk.gpx');
  });

  it('survives a malformed percent escape', () => {
    expect(classifyIncomingUrl('content://p/100%zz')).toEqual({
      uri: 'content://p/100%zz',
      fileName: '100%zz',
    });
  });
});

describe('stagedFileName', () => {
  it('names a GPX copy .gpx', () => {
    expect(stagedFileName('walk.gpx', GPX)).toBe('incoming.gpx');
  });

  it('names a handoff copy .tracknotes.json', () => {
    expect(stagedFileName('x.json', HANDOFF)).toBe('incoming.tracknotes.json');
  });

  it('falls back to the bytes for an opaque name', () => {
    expect(stagedFileName('', HANDOFF)).toBe('incoming.tracknotes.json');
    expect(stagedFileName('', GPX)).toBe('incoming.gpx');
  });
});

describe('stageIncomingFile', () => {
  it('refuses a file over the import cap without reading it', async () => {
    mockFiles['content://provider/huge'] = GPX;
    mockSizes['content://provider/huge'] = MAX_INCOMING_BYTES + 1;

    await expect(
      stageIncomingFile({ uri: 'content://provider/huge', fileName: 'huge.gpx' }),
    ).rejects.toThrow(/the limit is 20\.0 MB/);
    expect(mockReads).toEqual([]);
    expect(mockWritten).toEqual([]);
  });

  it('stages a file at the cap, and one whose size the provider does not report', async () => {
    mockFiles['content://provider/at-cap'] = GPX;
    mockSizes['content://provider/at-cap'] = MAX_INCOMING_BYTES;
    await expect(
      stageIncomingFile({ uri: 'content://provider/at-cap', fileName: 'walk.gpx' }),
    ).resolves.toMatchObject({ fileName: 'walk.gpx' });

    mockFiles['content://provider/unsized'] = GPX;
    await expect(
      stageIncomingFile({ uri: 'content://provider/unsized', fileName: 'walk.gpx' }),
    ).resolves.toMatchObject({ fileName: 'walk.gpx' });
  });

  it('copies the file into the cache and reports the staged URI', async () => {
    mockFiles['content://provider/doc/1'] = GPX;

    const staged = await stageIncomingFile({
      uri: 'content://provider/doc/1',
      fileName: 'walk.gpx',
    });

    expect(staged.uri).toBe(`file:///cache/${INCOMING_DIR}/incoming.gpx`);
    expect(mockWritten).toEqual([{ uri: staged.uri, text: GPX }]);
  });

  describe('the copy iOS makes in Documents/Inbox', () => {
    const os = Platform.OS;
    afterEach(() => {
      Platform.OS = os;
    });
    const inbox = 'file:///private/var/mobile/Application/1/Documents/Inbox/walk.gpx';

    it.each([
      ['ios', inbox, [inbox]],
      ['ios', 'file:///private/var/mobile/Elsewhere/walk.gpx', []],
      ['android', 'file:///storage/emulated/0/Documents/Inbox/walk.gpx', []],
    ] as const)('on %s, %s deletes %j', async (platform, uri, deleted) => {
      Platform.OS = platform;
      mockFiles[uri] = GPX;
      await stageIncomingFile({ uri, fileName: 'walk.gpx' });
      expect(mockDeleted).toEqual(deleted);
    });
  });

  it('keeps the original file name, which only ever suggests a guide name', async () => {
    mockFiles['content://provider/doc/1'] = GPX;
    const staged = await stageIncomingFile({
      uri: 'content://provider/doc/1',
      fileName: '2026-08-22 walk.gpx',
    });
    expect(staged.fileName).toBe('2026-08-22 walk.gpx');
  });

  it('wipes a previous staged file rather than accumulating', async () => {
    mockDirectoryExists = true;
    mockFiles['content://provider/doc/1'] = GPX;

    await stageIncomingFile({ uri: 'content://provider/doc/1', fileName: 'walk.gpx' });

    expect(mockDirectoryOps).toEqual([
      `delete:file:///cache/${INCOMING_DIR}`,
      `create:file:///cache/${INCOMING_DIR}`,
    ]);
  });

  it('does not try to delete a directory that is not there yet', async () => {
    mockFiles['content://provider/doc/1'] = GPX;
    await stageIncomingFile({ uri: 'content://provider/doc/1', fileName: 'walk.gpx' });
    expect(mockDirectoryOps).toEqual([`create:file:///cache/${INCOMING_DIR}`]);
  });

  it('propagates an unreadable source, so the caller can say so', async () => {
    await expect(
      stageIncomingFile({ uri: 'content://provider/gone', fileName: 'walk.gpx' }),
    ).rejects.toThrow(/ENOENT/);
  });
});

describe('incomingImportRoute', () => {
  it('builds the params app/import.tsx reads', () => {
    expect(
      incomingImportRoute({ uri: 'file:///cache/incoming/incoming.gpx', fileName: 'walk.gpx' }),
    ).toEqual({
      pathname: '/import',
      params: { uri: 'file:///cache/incoming/incoming.gpx', fileName: 'walk.gpx' },
    });
  });
});

describe('useIncomingFile', () => {
  function Probe(): null {
    useIncomingFile();
    return null;
  }

  async function render(): Promise<void> {
    await act(async () => {
      TestRenderer.create(React.createElement(Probe));
    });
  }

  it('stages an incoming file and pushes the import screen', async () => {
    mockUrl = 'content://provider/documents/larapinta.gpx';
    mockFiles[mockUrl] = GPX;

    await render();

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/import',
      params: { uri: `file:///cache/${INCOMING_DIR}/incoming.gpx`, fileName: 'larapinta.gpx' },
    });
    // The screen must never see the content:// URI: its read grant dies with
    // the activity that received the intent.
    expect(mockPush.mock.calls[0][0].params.uri).not.toContain('content://');
  });

  it('leaves deep links to expo-router', async () => {
    mockUrl = 'tracknotes://guide/bibbulmun-track';
    await render();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('does nothing before the root navigator exists', async () => {
    mockNavigationState = undefined;
    mockUrl = 'file:///tmp/walk.gpx';
    mockFiles[mockUrl] = GPX;

    await render();

    expect(mockPush).not.toHaveBeenCalled();
  });

  it('imports a given URL only once, however often the layout re-renders', async () => {
    mockUrl = 'file:///tmp/walk.gpx';
    mockFiles[mockUrl] = GPX;

    let renderer: ReturnType<typeof TestRenderer.create> | undefined;
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(Probe));
    });
    await act(async () => {
      renderer?.update(React.createElement(Probe));
    });

    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('alerts instead of navigating when the file cannot be read', async () => {
    mockUrl = 'content://provider/gone';

    await render();

    expect(mockPush).not.toHaveBeenCalled();
    expect(mockAlert).toHaveBeenCalledWith(
      'Could not open that file',
      expect.stringMatching(/ENOENT/),
    );
  });

  describe('a file opened while the app is running', () => {
    const WALK = 'content://provider/documents/walk.gpx';
    let now: jest.SpyInstance;
    let clock = 0;

    beforeEach(() => {
      clock = 1_000_000;
      now = jest.spyOn(Date, 'now').mockImplementation(() => clock);
      mockFiles[WALK] = GPX;
    });
    afterEach(() => now.mockRestore());

    const open = (url: string) =>
      act(async () => {
        mockUrlListener?.({ url });
      });

    it('imports the same file again when it is opened again', async () => {
      await render();
      await open(WALK);
      clock += 60_000;
      await open(WALK);

      expect(mockPush).toHaveBeenCalledTimes(2);
    });

    it('takes one open reported twice for one', async () => {
      mockUrl = WALK;
      await render();
      clock += REPEAT_DELIVERY_MS - 1;
      await open(WALK);

      expect(mockPush).toHaveBeenCalledTimes(1);
    });

    it('re-reads a file opened again over its own review in place', async () => {
      let renderer!: ReturnType<typeof TestRenderer.create>;
      await act(async () => {
        renderer = TestRenderer.create(React.createElement(Probe));
      });
      await open(WALK);
      mockPathname = '/import';
      await act(async () => renderer.update(React.createElement(Probe)));
      clock += 60_000;
      await open(WALK);

      expect(mockPush).toHaveBeenCalledTimes(1);
      expect(mockReplace).toHaveBeenCalledTimes(1);
    });
  });
});
