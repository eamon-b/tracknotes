/**
 * The hand-off layer with every native module mocked: which intent, MIME type,
 * UTI and URI each action sends, and what it reports back.
 *
 * Jest runs on Node, so this proves the calls, not that a maker's app answers
 * them; that is the device test (`plans/watch-export.md` section 6 B).
 */

import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { readFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { Platform } from 'react-native';
import { WATCH_BRANDS, WATCH_BRAND_ORDER } from '@lib/watch-brands';
import { WATCH_FORMATS } from '@lib/watch-export';
import * as WatchHandoff from '../../../../modules/watch-handoff';
import {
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

// The codes are the ones the Kotlin module rejects with (`WatchHandoffModule.kt`).
jest.mock('../../../../modules/watch-handoff', () => ({
  VIEW_NO_HANDLER: 'ERR_NO_HANDLER',
  VIEW_UNAVAILABLE: 'ERR_UNAVAILABLE',
  viewFile: jest.fn(async () => ({ chooser: true })),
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
const viewFile = WatchHandoff.viewFile as jest.Mock;
/** A rejection as the native module makes it: an error with a code. */
const coded = (code: string, message: string) => Object.assign(new Error(message), { code });
const noHandler = () => coded(WatchHandoff.VIEW_NO_HANDLER, 'No other app opens it');
const share = Sharing.shareAsync as jest.Mock;
const pickDirectory = FileSystem.Directory.pickDirectoryAsync as unknown as jest.Mock;

const CONTENT_URI =
  'content://com.tracknotes.app.FileSystemFileProvider/cached_expo_files/watch-export/day-3.gpx';
const COROS = 'com.yf.smart.coros.dist';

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
  viewFile.mockImplementation(async () => ({ chooser: true }));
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
  it('views the content URI through Android’s list, which the module keeps Tracknotes out of', async () => {
    const result = await openWith(gpxFile(), 'gpx');
    expect(viewFile).toHaveBeenCalledTimes(1);
    expect(viewFile).toHaveBeenCalledWith(CONTENT_URI, 'application/gpx+xml', {
      title: 'Open day-3.gpx with',
    });
    expect(result).toEqual({ kind: 'launched', attempt: { mimeType: 'application/gpx+xml' } });
  });

  it('never hands a file:// URI to another app', async () => {
    await openWith(gpxFile(), 'gpx', 'coros');
    for (const [uri] of viewFile.mock.calls) expect(uri).toMatch(/^content:\/\//);
  });

  it('confines the first attempt to the COROS app, by package and no activity name', async () => {
    const result = await openWith(gpxFile(), 'gpx', 'coros');
    expect(viewFile).toHaveBeenCalledTimes(1);
    expect(viewFile.mock.calls[0][1]).toBe('application/gpx+xml');
    expect(viewFile.mock.calls[0][2]).toEqual({ packageName: COROS, title: 'Open day-3.gpx with' });
    expect(result).toEqual({
      kind: 'launched',
      attempt: { mimeType: 'application/gpx+xml', packageName: COROS },
    });
  });

  it('falls back to Android’s list when the named app is missing or takes no such file', async () => {
    viewFile.mockImplementation(async (_uri, _type, options: { packageName?: string }) => {
      if (options.packageName) throw noHandler();
      return { chooser: true };
    });
    const result = await openWith(gpxFile(), 'gpx', 'coros');
    // Two confined attempts (one per MIME type), then the first open one.
    expect(viewFile).toHaveBeenCalledTimes(3);
    expect(result).toEqual({ kind: 'launched', attempt: { mimeType: 'application/gpx+xml' } });
  });

  it('goes straight to Android’s list for a brand whose app is not known to take the intent', async () => {
    await openWith(gpxFile(), 'gpx', 'garmin');
    expect(viewFile.mock.calls[0][2]).not.toHaveProperty('packageName');
  });

  it('tries the next MIME type when no other app takes the first', async () => {
    viewFile.mockImplementation(async (_uri, type: string) => {
      if (type !== 'application/octet-stream') throw noHandler();
      return { chooser: true };
    });
    const result = await openWith(gpxFile(), 'gpx');
    expect(result).toEqual({
      kind: 'launched',
      attempt: { mimeType: 'application/octet-stream' },
    });
  });

  it('reports no handler, with what was tried, when no other app takes any intent', async () => {
    viewFile.mockRejectedValue(noHandler());
    const result = await openWith(gpxFile(), 'gpx');
    expect(viewFile).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      kind: 'no-handler',
      tried: [{ mimeType: 'application/gpx+xml' }, { mimeType: 'application/octet-stream' }],
    });
  });

  it('reports any other rejection as the failure it is, and tries nothing after it', async () => {
    viewFile.mockRejectedValue(coded('ERR_NOT_ALLOWED', 'Permission Denial: starting Intent'));
    const result = await openWith(gpxFile(), 'gpx', 'coros');
    expect(viewFile).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      kind: 'failed',
      attempt: { mimeType: 'application/gpx+xml', packageName: COROS },
      code: 'ERR_NOT_ALLOWED',
      message: 'Permission Denial: starting Intent',
    });
    // An error with no code (a build without the module throws one with a code) is still a failure.
    viewFile.mockRejectedValue(new Error('boom'));
    await expect(openWith(fitFile(), 'fit')).resolves.toMatchObject({
      kind: 'failed',
      code: 'ERR_UNKNOWN',
      message: 'boom',
    });
  });

  it('is refused on iOS, which has no such intent', async () => {
    mockPlatform.OS = 'ios';
    await expect(openWith(gpxFile(), 'gpx')).rejects.toThrow(/Android only/);
    expect(viewFile).not.toHaveBeenCalled();
  });
});

describe('openWithAttempts', () => {
  it('sends a FIT as octet-stream only: no app filters on application/vnd.ant.fit', () => {
    expect(openWithAttempts('fit')).toEqual([{ mimeType: 'application/octet-stream' }]);
  });

  it('only confines the intent for a brand whose app has been seen to take it', () => {
    const targeted = WATCH_BRAND_ORDER.filter((id) =>
      openWithAttempts('gpx', id).some((attempt) => attempt.packageName),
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

  it('are each declared in the native module’s <queries>, or it could not see the apps that take them', () => {
    // Without the entry Android hides those apps from the module's query, and
    // it would report "no other app" for a type that has one.
    const manifest = readFileSync(
      joinPath(__dirname, '../../../../modules/watch-handoff/android/src/main/AndroidManifest.xml'),
      'utf8',
    );
    const declared = [...manifest.matchAll(/android:scheme="content" android:mimeType="([^"]+)"/g)]
      .map((match) => match[1])
      .sort();
    const sent = [
      ...new Set(Object.values(WATCH_FORMATS).flatMap((format) => [...format.viewMimeTypes])),
    ].sort();
    expect(declared).toEqual(sent);
  });
});

describe('result lines', () => {
  const every = [
    openWithResultText({ kind: 'launched', attempt: { mimeType: 'x' } }, 'gpx', 'garmin'),
    openWithResultText(
      {
        kind: 'launched',
        attempt: { mimeType: 'x', packageName: 'p' },
      },
      'gpx',
      'coros',
    ),
    openWithResultText({ kind: 'no-handler', tried: [] }, 'fit'),
    saveResultText({ kind: 'saved', uri: 'content://x', name: 'day-3.gpx' }),
    saveResultText({ kind: 'cancelled' }),
    saveResultText({ kind: 'share-sheet-shown' }),
    SHARE_RESULT_TEXT,
  ];

  it('say what was launched, never that anything reached a watch', () => {
    for (const line of every) expect(line).not.toMatch(/sent|watch|imported the route/i);
    expect(every[0]).toMatch(/^Passed to Android to open in another app/);
    expect(every[1]).toMatch(/^Opened in COROS\./);
    expect(every[2]).toBe(
      'No other app on this phone opens FIT files this way. Try Share or Save to device.',
    );
    expect(every[3]).toBe('Saved day-3.gpx to the folder you picked.');
    expect(every[4]).toBe('Not saved: no folder was picked.');
  });

  it('runHandoff runs the action and returns its line', async () => {
    await expect(runHandoff('share', gpxFile(), 'gpx', 'garmin')).resolves.toBe(SHARE_RESULT_TEXT);
    viewFile.mockRejectedValue(noHandler());
    await expect(runHandoff('open-with', gpxFile(), 'gpx', 'garmin')).resolves.toBe(
      'No other app on this phone opens GPX files this way. Try Share or Save to device.',
    );
    pickDirectory.mockRejectedValueOnce(new Error('cancelled by the user'));
    await expect(runHandoff('save', gpxFile(), 'gpx')).resolves.toBe(
      'Not saved: no folder was picked.',
    );
  });

  it('runHandoff throws Android’s own refusal, so it is not shown as "no app"', async () => {
    viewFile.mockRejectedValue(coded('ERR_NO_ACTIVITY', 'Tracknotes is not on screen'));
    await expect(runHandoff('open-with', gpxFile(), 'gpx', 'garmin')).rejects.toThrow(
      'Android did not open the file (ERR_NO_ACTIVITY): Tracknotes is not on screen',
    );
  });
});
