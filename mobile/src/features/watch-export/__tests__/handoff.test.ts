/**
 * The hand-off layer with every native module mocked: which intent, MIME type,
 * UTI and URI each action sends, and what it reports back.
 *
 * Jest runs on Node, so this proves the calls, not that a maker's app answers
 * them; that is the device test (`plans/watch-export.md` section 6 B).
 */

import * as FileSystem from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import { WATCH_BRANDS, WATCH_BRAND_ORDER } from '@lib/watch-brands';
import { WATCH_FORMATS } from '@lib/watch-export';
import {
  FLAG_GRANT_READ_URI_PERMISSION,
  SHARE_RESULT_TEXT,
  handoffActions,
  openWith,
  openWithAttempts,
  openWithResultText,
  runHandoff,
  saveResultText,
  saveToDevice,
  shareFile,
} from '../handoff';
import { deleteHandoffFiles, writeHandoffFiles } from '../handoff-file';

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));

jest.mock('expo-intent-launcher', () => ({
  startActivityAsync: jest.fn(async () => ({ resultCode: 0 })),
}));

jest.mock('expo-file-system/legacy', () => ({
  getContentUriAsync: jest.fn(async (uri: string) =>
    uri.replace(
      'file:///cache/',
      'content://com.tracknotes.app.FileSystemFileProvider/cached_expo_files/',
    ),
  ),
}));

/** An in-memory stand-in for expo-file-system's object API. */
jest.mock('expo-file-system', () => {
  const files = new Map<string, string | Uint8Array>();
  const join = (parts: unknown[]) =>
    parts
      .map((part) => (typeof part === 'string' ? part : (part as { uri: string }).uri))
      .join('/');
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get name() {
      return this.uri.slice(this.uri.lastIndexOf('/') + 1);
    }
    writeSync(contents: string | Uint8Array) {
      files.set(this.uri, contents);
    }
    async write(contents: string | Uint8Array) {
      files.set(this.uri, contents);
    }
    async bytes() {
      const contents = files.get(this.uri);
      return typeof contents === 'string' ? new TextEncoder().encode(contents) : contents;
    }
  }
  class Directory {
    static pickDirectoryAsync = jest.fn();
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return [...files.keys()].some((uri) => uri.startsWith(`${this.uri}/`));
    }
    delete() {
      for (const uri of [...files.keys()]) if (uri.startsWith(`${this.uri}/`)) files.delete(uri);
    }
    create() {}
    createFile(name: string) {
      return new File(this, name);
    }
  }
  return { File, Directory, Paths: { cache: { uri: 'file:///cache' } }, __files: files };
});

const mockPlatform = Platform as { OS: string };
const files = (FileSystem as unknown as { __files: Map<string, string | Uint8Array> }).__files;
const startActivity = IntentLauncher.startActivityAsync as jest.Mock;
const share = Sharing.shareAsync as jest.Mock;
const pickDirectory = FileSystem.Directory.pickDirectoryAsync as unknown as jest.Mock;

const CONTENT_URI =
  'content://com.tracknotes.app.FileSystemFileProvider/cached_expo_files/watch-export/day-3.gpx';
const COROS_ACTIVITY = 'com.yf.smart.weloopx.module.explore.ExploreDetailActivity';

const gpxFile = () =>
  writeHandoffFiles([{ fileName: 'day-3.gpx', contents: '<gpx/>', format: 'gpx' }])[0];
const fitFile = () =>
  writeHandoffFiles([
    { fileName: 'day-3.fit', contents: new Uint8Array([14, 16, 0]), format: 'fit' },
  ])[0];

beforeEach(() => {
  mockPlatform.OS = 'android';
  files.clear();
  jest.clearAllMocks();
  startActivity.mockImplementation(async () => ({ resultCode: 0 }));
});

describe('writeHandoffFiles', () => {
  it('keeps only the latest export in the folder, text and bytes alike', () => {
    gpxFile();
    const written = writeHandoffFiles([
      { fileName: 'ta-d12a.fit', contents: new Uint8Array([14, 16]), format: 'fit' },
      { fileName: 'ta-d12b.fit', contents: new Uint8Array([14, 17]), format: 'fit' },
    ]);
    expect(written.map((file) => file.uri)).toEqual([
      'file:///cache/watch-export/ta-d12a.fit',
      'file:///cache/watch-export/ta-d12b.fit',
    ]);
    expect([...files.keys()]).toEqual(written.map((file) => file.uri));
    expect(files.get(written[1].uri)).toEqual(new Uint8Array([14, 17]));
    deleteHandoffFiles();
    expect(files.size).toBe(0);
  });

  it('refuses a name whose extension does not match the format, before writing anything', () => {
    // iOS and COROS's path-pattern filter both read the type from the extension.
    const write = (fileName: string, format: 'gpx' | 'fit') =>
      writeHandoffFiles([{ fileName, contents: '<gpx/>', format }]);
    expect(() => write('day-3.xml', 'gpx')).toThrow(/\*\.gpx/);
    expect(() => write('day-3', 'fit')).toThrow(/\*\.fit/);
    expect(files.size).toBe(0);
    expect(write('DAY-3.GPX', 'gpx')[0].name).toBe('DAY-3.GPX');
  });

  it('refuses two files of one name, which would leave one of them', () => {
    expect(() =>
      writeHandoffFiles([
        { fileName: 'a.gpx', contents: '1', format: 'gpx' },
        { fileName: 'A.gpx', contents: '2', format: 'gpx' },
      ]),
    ).toThrow(/both named/);
  });
});

describe('shareFile', () => {
  it('shares a GPX with the type the app already uses for plan exports', async () => {
    await shareFile(gpxFile(), 'gpx');
    expect(share).toHaveBeenCalledWith('file:///cache/watch-export/day-3.gpx', {
      mimeType: 'application/gpx+xml',
      UTI: 'com.topografix.gpx',
      dialogTitle: 'Send day-3.gpx',
    });
  });

  it('shares a FIT as octet-stream with no UTI, leaving iOS the extension', async () => {
    await shareFile(fitFile(), 'fit');
    const options = share.mock.calls[0][1];
    expect(options.mimeType).toBe('application/octet-stream');
    expect('UTI' in options).toBe(false);
  });

  it('throws when the device cannot share', async () => {
    (Sharing.isAvailableAsync as jest.Mock).mockResolvedValueOnce(false);
    await expect(shareFile(gpxFile(), 'gpx')).rejects.toThrow(/not available/);
    expect(share).not.toHaveBeenCalled();
  });
});

describe('openWith', () => {
  it('sends ACTION_VIEW on the content URI with read permission granted', async () => {
    const result = await openWith(gpxFile(), 'gpx');
    expect(startActivity).toHaveBeenCalledTimes(1);
    expect(startActivity).toHaveBeenCalledWith('android.intent.action.VIEW', {
      data: CONTENT_URI,
      type: 'application/gpx+xml',
      flags: FLAG_GRANT_READ_URI_PERMISSION,
    });
    expect(result).toEqual({ kind: 'launched', attempt: { mimeType: 'application/gpx+xml' } });
  });

  it('never hands a file:// URI to another app', async () => {
    await openWith(gpxFile(), 'gpx', 'coros');
    for (const [, params] of startActivity.mock.calls) {
      expect(params.data).toMatch(/^content:\/\//);
    }
  });

  it('names the COROS activity first when the brand is COROS', async () => {
    const result = await openWith(gpxFile(), 'gpx', 'coros');
    expect(startActivity).toHaveBeenCalledTimes(1);
    expect(startActivity.mock.calls[0][1]).toMatchObject({
      packageName: 'com.yf.smart.coros.dist',
      className: COROS_ACTIVITY,
      type: 'application/gpx+xml',
    });
    expect(result).toMatchObject({
      kind: 'launched',
      attempt: { target: { className: COROS_ACTIVITY } },
    });
  });

  it('falls back to the open list when the named app is missing or renamed its activity', async () => {
    startActivity.mockImplementation(async (_action: string, params: { className?: string }) => {
      if (params.className) throw new Error('No Activity found to handle Intent');
      return { resultCode: 0 };
    });
    const result = await openWith(gpxFile(), 'gpx', 'coros');
    // Two targeted attempts (one per MIME type), then the first untargeted one.
    expect(startActivity).toHaveBeenCalledTimes(3);
    expect(result).toEqual({ kind: 'launched', attempt: { mimeType: 'application/gpx+xml' } });
  });

  it('goes straight to the open list for a brand whose activity is not known', async () => {
    await openWith(gpxFile(), 'gpx', 'garmin');
    expect(startActivity.mock.calls[0][1]).not.toHaveProperty('className');
  });

  it('tries the next MIME type when nothing takes the first', async () => {
    startActivity.mockImplementation(async (_action: string, params: { type: string }) => {
      if (params.type !== 'application/octet-stream') throw new Error('No Activity found');
      return { resultCode: 0 };
    });
    const result = await openWith(gpxFile(), 'gpx');
    expect(result).toEqual({
      kind: 'launched',
      attempt: { mimeType: 'application/octet-stream' },
    });
  });

  it('reports no handler, with what was tried, when every intent is refused', async () => {
    startActivity.mockRejectedValue(new Error('No Activity found to handle Intent'));
    const result = await openWith(fitFile(), 'fit');
    expect(result).toEqual({
      kind: 'no-handler',
      tried: [{ mimeType: 'application/octet-stream' }],
      lastError: 'No Activity found to handle Intent',
    });
  });

  it('is refused on iOS, which has no such intent', async () => {
    mockPlatform.OS = 'ios';
    await expect(openWith(gpxFile(), 'gpx')).rejects.toThrow(/Android only/);
    expect(startActivity).not.toHaveBeenCalled();
  });
});

describe('openWithAttempts', () => {
  it('sends a FIT as octet-stream only: no app filters on application/vnd.ant.fit', () => {
    expect(openWithAttempts('fit')).toEqual([{ mimeType: 'application/octet-stream' }]);
  });

  it('only targets a brand whose activity has been read off a device', () => {
    const targeted = WATCH_BRAND_ORDER.filter((id) =>
      openWithAttempts('gpx', id).some((attempt) => attempt.target),
    );
    expect(targeted).toEqual(['coros']);
  });
});

describe('saveToDevice', () => {
  it('creates the file in the folder the hiker picked and copies the bytes', async () => {
    pickDirectory.mockResolvedValueOnce(
      new FileSystem.Directory('content://downloads/tree/Routes'),
    );
    const result = await saveToDevice(fitFile(), 'fit');
    expect(result).toEqual({
      kind: 'saved',
      uri: 'content://downloads/tree/Routes/day-3.fit',
      name: 'day-3.fit',
    });
    expect(files.get('content://downloads/tree/Routes/day-3.fit')).toEqual(
      new Uint8Array([14, 16, 0]),
    );
  });

  it('reports a dismissed picker as cancelled, not as an error', async () => {
    pickDirectory.mockRejectedValueOnce(new Error('The file picker was cancelled by the user'));
    await expect(saveToDevice(gpxFile(), 'gpx')).resolves.toEqual({ kind: 'cancelled' });
  });

  it('rethrows any other picker failure', async () => {
    pickDirectory.mockRejectedValueOnce(new Error('The app context is missing.'));
    await expect(saveToDevice(gpxFile(), 'gpx')).rejects.toThrow(/app context/);
  });

  it('uses the share sheet on iOS, where Save to Files lives', async () => {
    mockPlatform.OS = 'ios';
    await expect(saveToDevice(gpxFile(), 'gpx')).resolves.toEqual({ kind: 'share-sheet-shown' });
    expect(share).toHaveBeenCalledTimes(1);
    expect(pickDirectory).not.toHaveBeenCalled();
  });
});

describe('handoffActions', () => {
  it('offers only the share sheet on iOS', () => {
    expect(handoffActions('ios')).toEqual(['share']);
    expect(handoffActions('ios', 'samsung')).toEqual(['share']);
  });

  it("offers all three on Android, led by the brand's usual way in", () => {
    expect(handoffActions('android')).toEqual(['open-with', 'share', 'save']);
    expect(handoffActions('android', 'garmin')[0]).toBe('open-with');
    expect(handoffActions('android', 'coros')[0]).toBe('open-with');
    for (const brand of ['samsung', 'huawei', 'polar'] as const) {
      expect(handoffActions('android', brand)).toEqual(['save', 'open-with', 'share']);
    }
    expect(handoffActions('android', 'apple-watch')[0]).toBe('share');
    for (const id of WATCH_BRAND_ORDER) {
      expect([...handoffActions('android', id)].sort()).toEqual(['open-with', 'save', 'share']);
      // The first button is the shared table's answer, not a second opinion.
      const usual = WATCH_BRANDS[id].handoff.android;
      const first = usual === 'save-then-import' || usual === 'website' ? 'save' : usual;
      expect(handoffActions('android', id)[0]).toBe(first);
    }
  });
});

describe('the types a file travels under', () => {
  it('are the shared table: no view intent with a type no receiver is known to filter on', () => {
    const known = ['application/gpx+xml', 'application/xml', 'application/octet-stream'];
    for (const format of Object.values(WATCH_FORMATS)) {
      for (const mime of format.viewMimeTypes) expect(known).toContain(mime);
    }
  });
});

describe('result lines', () => {
  const every = [
    openWithResultText({ kind: 'launched', attempt: { mimeType: 'x' } }, 'gpx', 'garmin'),
    openWithResultText(
      {
        kind: 'launched',
        attempt: { mimeType: 'x', target: { packageName: 'p', className: 'c' } },
      },
      'gpx',
      'coros',
    ),
    openWithResultText({ kind: 'no-handler', tried: [], lastError: '' }, 'fit'),
    saveResultText({ kind: 'saved', uri: 'content://x', name: 'day-3.gpx' }),
    saveResultText({ kind: 'cancelled' }),
    saveResultText({ kind: 'share-sheet-shown' }),
    SHARE_RESULT_TEXT,
  ];

  it('say what was launched, never that anything reached a watch', () => {
    for (const line of every) expect(line).not.toMatch(/sent|watch|imported the route/i);
    expect(every[0]).toMatch(/^Passed to Android to open in another app/);
    expect(every[1]).toMatch(/^Opened in COROS\./);
    expect(every[2]).toBe('No app on this phone opens FIT files.');
    expect(every[3]).toBe('Saved day-3.gpx to the folder you picked.');
    expect(every[4]).toBe('Not saved: no folder was picked.');
  });

  it('runHandoff runs the action and returns its line', async () => {
    await expect(runHandoff('share', gpxFile(), 'gpx', 'garmin')).resolves.toBe(SHARE_RESULT_TEXT);
    startActivity.mockRejectedValue(new Error('No Activity found'));
    await expect(runHandoff('open-with', gpxFile(), 'gpx', 'garmin')).resolves.toBe(
      'No app on this phone opens GPX files.',
    );
    pickDirectory.mockRejectedValueOnce(new Error('cancelled by the user'));
    await expect(runHandoff('save', gpxFile(), 'gpx')).resolves.toBe(
      'Not saved: no folder was picked.',
    );
  });
});
