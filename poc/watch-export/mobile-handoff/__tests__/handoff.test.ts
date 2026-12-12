/**
 * The handoff layer with every native module mocked: which intent, MIME type,
 * UTI and URI each action sends, and what it reports back.
 *
 * Jest runs on Node, so this proves the calls, not that a vendor app answers
 * them; that is the device checklist in README.md.
 */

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
    createFile(name: string, mimeType: string | null) {
      const file = new File(this, name);
      (file as unknown as { mimeType: string | null }).mimeType = mimeType;
      return file;
    }
  }
  return { File, Directory, Paths: { cache: { uri: 'file:///cache' } }, __files: files };
});

import * as FileSystem from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import {
  FLAG_GRANT_READ_URI_PERMISSION,
  FORMAT_TYPES,
  WATCH_APPS,
  deleteHandoffFile,
  handoffActions,
  openWith,
  openWithAttempts,
  saveToDevice,
  shareFile,
  writeHandoffFile,
  type WatchAppId,
} from '../handoff';

const mockPlatform = Platform as { OS: string };
const files = (FileSystem as unknown as { __files: Map<string, string | Uint8Array> }).__files;
const startActivity = IntentLauncher.startActivityAsync as jest.Mock;
const share = Sharing.shareAsync as jest.Mock;
const pickDirectory = FileSystem.Directory.pickDirectoryAsync as unknown as jest.Mock;

const CONTENT_URI =
  'content://com.tracknotes.app.FileSystemFileProvider/cached_expo_files/watch-export/day-3.gpx';
const COROS_ACTIVITY = 'com.yf.smart.weloopx.module.explore.ExploreDetailActivity';

beforeEach(() => {
  mockPlatform.OS = 'android';
  files.clear();
  jest.clearAllMocks();
  startActivity.mockImplementation(async () => ({ resultCode: 0 }));
});

describe('writeHandoffFile', () => {
  it('keeps exactly one file in the handoff folder', () => {
    writeHandoffFile('day-2.gpx', '<gpx/>', 'gpx');
    const file = writeHandoffFile('day-3.fit', new Uint8Array([14, 16]), 'fit');
    expect(file.uri).toBe('file:///cache/watch-export/day-3.fit');
    expect([...files.keys()]).toEqual(['file:///cache/watch-export/day-3.fit']);
    deleteHandoffFile();
    expect(files.size).toBe(0);
  });

  it('refuses a name whose extension does not match the format', () => {
    // iOS and COROS's path-pattern filter both read the type from the extension.
    expect(() => writeHandoffFile('day-3.xml', '<gpx/>', 'gpx')).toThrow(/\*\.gpx/);
    expect(() => writeHandoffFile('day-3', new Uint8Array(1), 'fit')).toThrow(/\*\.fit/);
    expect(writeHandoffFile('DAY-3.GPX', '<gpx/>', 'gpx').name).toBe('DAY-3.GPX');
  });
});

describe('shareFile', () => {
  it('shares a GPX with the type the app already uses for plan exports', async () => {
    const file = writeHandoffFile('day-3.gpx', '<gpx/>', 'gpx');
    await shareFile(file, 'gpx');
    expect(share).toHaveBeenCalledWith('file:///cache/watch-export/day-3.gpx', {
      mimeType: 'application/gpx+xml',
      UTI: 'com.topografix.gpx',
      dialogTitle: 'Send day-3.gpx',
    });
  });

  it('shares a FIT as octet-stream with no UTI, leaving iOS the extension', async () => {
    const file = writeHandoffFile('day-3.fit', new Uint8Array([14, 16]), 'fit');
    await shareFile(file, 'fit');
    const options = share.mock.calls[0][1];
    expect(options.mimeType).toBe('application/octet-stream');
    expect('UTI' in options).toBe(false);
  });

  it('throws when the device cannot share', async () => {
    (Sharing.isAvailableAsync as jest.Mock).mockResolvedValueOnce(false);
    const file = writeHandoffFile('day-3.gpx', '<gpx/>', 'gpx');
    await expect(shareFile(file, 'gpx')).rejects.toThrow(/not available/);
    expect(share).not.toHaveBeenCalled();
  });
});

describe('openWith', () => {
  it('sends ACTION_VIEW on the content URI with read permission granted', async () => {
    const file = writeHandoffFile('day-3.gpx', '<gpx/>', 'gpx');
    const result = await openWith(file, 'gpx');
    expect(startActivity).toHaveBeenCalledTimes(1);
    expect(startActivity).toHaveBeenCalledWith('android.intent.action.VIEW', {
      data: CONTENT_URI,
      type: 'application/gpx+xml',
      flags: FLAG_GRANT_READ_URI_PERMISSION,
    });
    expect(result).toEqual({ kind: 'launched', attempt: { mimeType: 'application/gpx+xml' } });
  });

  it('never hands a file:// URI to another app', async () => {
    const file = writeHandoffFile('day-3.gpx', '<gpx/>', 'gpx');
    await openWith(file, 'gpx', 'coros');
    for (const [, params] of startActivity.mock.calls) {
      expect(params.data).toMatch(/^content:\/\//);
    }
  });

  it('names the COROS activity first when asked to open in COROS', async () => {
    const file = writeHandoffFile('day-3.gpx', '<gpx/>', 'gpx');
    const result = await openWith(file, 'gpx', 'coros');
    expect(startActivity).toHaveBeenCalledTimes(1);
    expect(startActivity.mock.calls[0][1]).toMatchObject({
      packageName: 'com.yf.smart.coros.dist',
      className: COROS_ACTIVITY,
      type: 'application/gpx+xml',
    });
    expect(result).toMatchObject({ kind: 'launched', attempt: { target: { className: COROS_ACTIVITY } } });
  });

  it('falls back to the open list when the named app is missing or renamed its activity', async () => {
    startActivity.mockImplementation(async (_action: string, params: { className?: string }) => {
      if (params.className) throw new Error('No Activity found to handle Intent');
      return { resultCode: 0 };
    });
    const file = writeHandoffFile('day-3.gpx', '<gpx/>', 'gpx');
    const result = await openWith(file, 'gpx', 'coros');
    // Two targeted attempts (one per MIME type), then the first untargeted one.
    expect(startActivity).toHaveBeenCalledTimes(3);
    expect(result).toEqual({ kind: 'launched', attempt: { mimeType: 'application/gpx+xml' } });
  });

  it('goes straight to the open list for an app whose activity is not known', async () => {
    const file = writeHandoffFile('day-3.gpx', '<gpx/>', 'gpx');
    await openWith(file, 'gpx', 'garmin');
    expect(startActivity.mock.calls[0][1]).not.toHaveProperty('className');
  });

  it('tries the next MIME type when nothing takes the first', async () => {
    startActivity.mockImplementation(async (_action: string, params: { type: string }) => {
      if (params.type !== 'application/octet-stream') throw new Error('No Activity found');
      return { resultCode: 0 };
    });
    const file = writeHandoffFile('day-3.gpx', '<gpx/>', 'gpx');
    const result = await openWith(file, 'gpx');
    expect(result).toEqual({ kind: 'launched', attempt: { mimeType: 'application/octet-stream' } });
  });

  it('reports no handler, with what was tried, when every intent is refused', async () => {
    startActivity.mockRejectedValue(new Error('No Activity found to handle Intent'));
    const file = writeHandoffFile('day-3.fit', new Uint8Array([14, 16]), 'fit');
    const result = await openWith(file, 'fit');
    expect(result).toEqual({
      kind: 'no-handler',
      tried: [{ mimeType: 'application/octet-stream' }],
      lastError: 'No Activity found to handle Intent',
    });
  });

  it('is refused on iOS, which has no such intent', async () => {
    mockPlatform.OS = 'ios';
    const file = writeHandoffFile('day-3.gpx', '<gpx/>', 'gpx');
    await expect(openWith(file, 'gpx')).rejects.toThrow(/Android only/);
    expect(startActivity).not.toHaveBeenCalled();
  });
});

describe('openWithAttempts', () => {
  it('sends a FIT as octet-stream only: no app filters on application/vnd.ant.fit', () => {
    expect(openWithAttempts('fit')).toEqual([{ mimeType: 'application/octet-stream' }]);
  });

  it('only targets an app whose activity has been read off a device', () => {
    const targeted = (Object.keys(WATCH_APPS) as WatchAppId[]).filter((id) =>
      openWithAttempts('gpx', id).some((attempt) => attempt.target),
    );
    expect(targeted).toEqual(['coros']);
  });
});

describe('saveToDevice', () => {
  it('creates the file in the folder the hiker picked and copies the bytes', async () => {
    pickDirectory.mockResolvedValueOnce(new FileSystem.Directory('content://downloads/tree/Routes'));
    const file = writeHandoffFile('day-3.fit', new Uint8Array([14, 16, 0]), 'fit');
    const result = await saveToDevice(file, 'fit');
    expect(result).toEqual({ kind: 'saved', uri: 'content://downloads/tree/Routes/day-3.fit' });
    expect(files.get('content://downloads/tree/Routes/day-3.fit')).toEqual(new Uint8Array([14, 16, 0]));
  });

  it('reports a dismissed picker as cancelled, not as an error', async () => {
    pickDirectory.mockRejectedValueOnce(new Error('The file picker was cancelled by the user'));
    const file = writeHandoffFile('day-3.gpx', '<gpx/>', 'gpx');
    await expect(saveToDevice(file, 'gpx')).resolves.toEqual({ kind: 'cancelled' });
  });

  it('rethrows any other picker failure', async () => {
    pickDirectory.mockRejectedValueOnce(new Error('The app context is missing.'));
    const file = writeHandoffFile('day-3.gpx', '<gpx/>', 'gpx');
    await expect(saveToDevice(file, 'gpx')).rejects.toThrow(/app context/);
  });

  it('uses the share sheet on iOS, where Save to Files lives', async () => {
    mockPlatform.OS = 'ios';
    const file = writeHandoffFile('day-3.gpx', '<gpx/>', 'gpx');
    await expect(saveToDevice(file, 'gpx')).resolves.toEqual({ kind: 'share-sheet-shown' });
    expect(share).toHaveBeenCalledTimes(1);
    expect(pickDirectory).not.toHaveBeenCalled();
  });
});

describe('handoffActions', () => {
  it('offers only the share sheet on iOS', () => {
    expect(handoffActions('ios')).toEqual(['share']);
    expect(handoffActions('ios', 'samsung')).toEqual(['share']);
  });

  it('offers all three on Android, led by the route the chosen app takes', () => {
    expect(handoffActions('android')).toEqual(['open-with', 'share', 'save']);
    expect(handoffActions('android', 'coros')[0]).toBe('open-with');
    expect(handoffActions('android', 'samsung')[0]).toBe('save');
    expect(handoffActions('android', 'polar')[0]).toBe('save');
    for (const id of Object.keys(WATCH_APPS) as WatchAppId[]) {
      expect([...handoffActions('android', id)].sort()).toEqual(['open-with', 'save', 'share']);
    }
  });
});

describe('FORMAT_TYPES', () => {
  it('never sends a view intent with a type no receiver is known to filter on', () => {
    const known = ['application/gpx+xml', 'application/xml', 'application/octet-stream'];
    for (const type of Object.values(FORMAT_TYPES)) {
      for (const mime of type.viewMimeTypes) expect(known).toContain(mime);
    }
  });
});
