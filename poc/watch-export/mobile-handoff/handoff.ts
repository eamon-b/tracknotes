/**
 * Proof of concept: handing a route file (GPX, FIT, TCX) from the Tracknotes
 * app to a watch vendor's phone app.
 *
 * There are three ways out of the app, and a vendor app answers only some:
 *
 *  - **Share**: the OS share sheet (`expo-sharing`). Android `ACTION_SEND`;
 *    iOS `UIActivityViewController`, where the entry is "Copy to <app>" or
 *    "Save to Files".
 *  - **Open with** (Android only): `ACTION_VIEW` on a `content://` URI with
 *    read permission granted (`expo-intent-launcher`). This is what a file
 *    manager sends, and it is the only intent several vendor apps import from.
 *  - **Save to device**: the Storage Access Framework on Android, the share
 *    sheet's "Save to Files" on iOS, for apps that only have an in-app picker.
 *
 * Nothing here reports "sent": none of the three tells the caller whether the
 * other app imported the file, so the outcome types say what was launched and
 * never what arrived.
 *
 * The evidence for every package name, MIME type and activity below is in
 * `README.md` next to this file.
 */

import { Directory, File, Paths } from 'expo-file-system';
// The object API has no content-URI accessor in expo-file-system 58; the legacy
// entry point still exports the one function that wraps the file in the
// module's own FileProvider (`<applicationId>.FileSystemFileProvider`).
import { getContentUriAsync } from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

export type HandoffFormat = 'gpx' | 'fit' | 'tcx';
export type HandoffPlatform = 'android' | 'ios';

/** `Intent.FLAG_GRANT_READ_URI_PERMISSION`. */
export const FLAG_GRANT_READ_URI_PERMISSION = 0x00000001;
const ACTION_VIEW = 'android.intent.action.VIEW';

interface FormatTypes {
  extension: string;
  /** MIME type on the Android `ACTION_SEND` intent, and for a SAF-created file. */
  shareMimeType: string;
  /**
   * MIME types to try on the Android `ACTION_VIEW` intent, most specific first.
   * A type no installed app has a filter for resolves to nothing, so a second
   * entry is a real fallback, not decoration.
   */
  viewMimeTypes: readonly string[];
  /**
   * iOS Uniform Type Identifier, or null to let iOS derive the type from the
   * file extension. `expo-sharing` only uses it to fix the extension, so it is
   * left null where iOS has no registered identifier to resolve.
   */
  uti: string | null;
}

export const FORMAT_TYPES: Record<HandoffFormat, FormatTypes> = {
  gpx: {
    extension: 'gpx',
    shareMimeType: 'application/gpx+xml',
    viewMimeTypes: ['application/gpx+xml', 'application/octet-stream'],
    uti: 'com.topografix.gpx',
  },
  fit: {
    extension: 'fit',
    // `application/vnd.ant.fit` is the registered type, but no app on the test
    // phone has a filter for it under either action; octet-stream is what
    // file managers send for a `.fit` and what COROS's filter lists.
    shareMimeType: 'application/octet-stream',
    viewMimeTypes: ['application/octet-stream'],
    uti: null,
  },
  tcx: {
    extension: 'tcx',
    shareMimeType: 'application/vnd.garmin.tcx+xml',
    viewMimeTypes: ['application/xml', 'application/octet-stream'],
    uti: null,
  },
};

/** How a vendor's phone app takes a route file, as far as the evidence goes. */
export type HandoffRoute =
  /** Android `ACTION_VIEW` ("Open with"). */
  | 'open-with'
  /** The share sheet (Android `ACTION_SEND`, iOS "Copy to <app>"). */
  | 'share'
  /** Save the file, then import it from inside the vendor app's own picker. */
  | 'save-then-import'
  /** No file import in the phone app at all (vendor's website only). */
  | 'none';

export type WatchAppId = 'garmin' | 'coros' | 'suunto' | 'polar' | 'zepp' | 'huawei' | 'samsung';

export interface WatchApp {
  label: string;
  androidPackage: string;
  /**
   * The exported activity whose filter takes `ACTION_VIEW` for a route file,
   * where it has been read off a device. `expo-intent-launcher` can only
   * target a component (package and class), not a bare package, so "Open in
   * COROS" needs it; null means the untargeted "Open with" list is the only
   * option until someone dumps that app's filters.
   */
  androidViewActivity: string | null;
  /** First choice per platform; the UI should still offer the others. */
  route: Record<HandoffPlatform, HandoffRoute>;
  /** `verified` = read from the installed app; `reported` = vendor or user reports; `unknown`. */
  confidence: Record<HandoffPlatform, 'verified' | 'reported' | 'unknown'>;
  /** Formats the vendor app is documented or observed to take from a file. */
  formats: readonly HandoffFormat[];
}

export const WATCH_APPS: Record<WatchAppId, WatchApp> = {
  coros: {
    label: 'COROS',
    androidPackage: 'com.yf.smart.coros.dist',
    androidViewActivity: 'com.yf.smart.weloopx.module.explore.ExploreDetailActivity',
    route: { android: 'open-with', ios: 'share' },
    confidence: { android: 'verified', ios: 'reported' },
    formats: ['gpx'],
  },
  garmin: {
    label: 'Garmin Connect',
    androidPackage: 'com.garmin.android.apps.connectmobile',
    androidViewActivity: null,
    route: { android: 'open-with', ios: 'share' },
    confidence: { android: 'reported', ios: 'reported' },
    formats: ['gpx', 'fit'],
  },
  suunto: {
    label: 'Suunto',
    androidPackage: 'com.stt.android.suunto',
    androidViewActivity: null,
    route: { android: 'open-with', ios: 'save-then-import' },
    confidence: { android: 'reported', ios: 'reported' },
    formats: ['gpx'],
  },
  zepp: {
    label: 'Zepp (Amazfit)',
    androidPackage: 'com.huami.watch.hmwatchmanager',
    androidViewActivity: null,
    route: { android: 'open-with', ios: 'share' },
    confidence: { android: 'reported', ios: 'reported' },
    formats: ['gpx', 'tcx'],
  },
  polar: {
    label: 'Polar Flow',
    androidPackage: 'fi.polar.polarflow',
    androidViewActivity: null,
    route: { android: 'none', ios: 'none' },
    confidence: { android: 'unknown', ios: 'unknown' },
    formats: ['gpx', 'tcx'],
  },
  huawei: {
    label: 'Huawei Health',
    androidPackage: 'com.huawei.health',
    androidViewActivity: null,
    route: { android: 'save-then-import', ios: 'save-then-import' },
    confidence: { android: 'reported', ios: 'reported' },
    formats: ['gpx'],
  },
  samsung: {
    label: 'Samsung Health',
    androidPackage: 'com.sec.android.app.shealth',
    androidViewActivity: null,
    route: { android: 'save-then-import', ios: 'none' },
    confidence: { android: 'reported', ios: 'unknown' },
    formats: ['gpx'],
  },
};

export type HandoffAction = 'open-with' | 'share' | 'save';

/**
 * The actions to offer, first choice first.
 *
 * Android gets all three, because no single one reaches every vendor app.
 * iOS has only the share sheet: "Copy to <app>" and "Save to Files" are both
 * entries in it, so a separate Save button would open the same sheet.
 */
export function handoffActions(platform: HandoffPlatform, app?: WatchAppId): readonly HandoffAction[] {
  if (platform === 'ios') return ['share'];
  const route = app ? WATCH_APPS[app].route.android : 'open-with';
  if (route === 'share') return ['share', 'open-with', 'save'];
  if (route === 'save-then-import' || route === 'none') return ['save', 'open-with', 'share'];
  return ['open-with', 'share', 'save'];
}

function currentPlatform(): HandoffPlatform {
  if (Platform.OS === 'android' || Platform.OS === 'ios') return Platform.OS;
  throw new Error(`File handoff is not available on ${Platform.OS}`);
}

/** Cache folder holding the latest handoff file (and nothing else). */
function handoffDir(): Directory {
  return new Directory(Paths.cache, 'watch-export');
}

/**
 * Write the file to be handed over, replacing any earlier one.
 *
 * The name's extension is what iOS reads the type from, and what COROS's
 * path-pattern filter and most Android receivers match, so it is checked here
 * and not left to the caller's luck. Synchronous on purpose: a sheet must not
 * open on a file still being written (the rule in `plan-export-file.ts`).
 */
export function writeHandoffFile(fileName: string, contents: string | Uint8Array, format: HandoffFormat): File {
  const extension = `.${FORMAT_TYPES[format].extension}`;
  if (!fileName.toLowerCase().endsWith(extension)) {
    throw new Error(`A ${format} handoff file must be named *${extension}, got "${fileName}"`);
  }
  const dir = handoffDir();
  if (dir.exists) dir.delete();
  dir.create({ intermediates: true, idempotent: true });
  const file = new File(dir, fileName);
  file.writeSync(contents);
  return file;
}

/** Remove the last handoff file, if one is still in the cache (for account deletion). */
export function deleteHandoffFile(): void {
  const dir = handoffDir();
  if (dir.exists) dir.delete();
}

/**
 * Open the OS share sheet on the file.
 *
 * Resolves when the sheet closes; `expo-sharing` does not say whether a target
 * was chosen, so there is no result.
 */
export async function shareFile(file: File, format: HandoffFormat): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('Sharing is not available on this device');
  }
  const type = FORMAT_TYPES[format];
  await Sharing.shareAsync(file.uri, {
    mimeType: type.shareMimeType,
    // With no identifier iOS keeps the file's own extension, which is the
    // right answer for .fit and .tcx.
    ...(type.uti ? { UTI: type.uti } : {}),
    dialogTitle: `Send ${file.name}`,
  });
}

export interface OpenWithAttempt {
  mimeType: string;
  /** Set when the intent named one app's activity; absent for the "Open with" list. */
  target?: { packageName: string; className: string };
}

export type OpenWithResult =
  /** An activity was started with this intent; whether it imported the file is unknown. */
  | { kind: 'launched'; attempt: OpenWithAttempt }
  /** Nothing on the phone took any of the intents tried. */
  | { kind: 'no-handler'; tried: readonly OpenWithAttempt[]; lastError: string };

/** The intents `openWith` tries, in order: the named app first, then the open list per MIME type. */
export function openWithAttempts(format: HandoffFormat, app?: WatchAppId): OpenWithAttempt[] {
  const mimeTypes = FORMAT_TYPES[format].viewMimeTypes;
  const attempts: OpenWithAttempt[] = [];
  const target = app ? WATCH_APPS[app] : undefined;
  if (target?.androidViewActivity) {
    for (const mimeType of mimeTypes) {
      attempts.push({
        mimeType,
        target: { packageName: target.androidPackage, className: target.androidViewActivity },
      });
    }
  }
  for (const mimeType of mimeTypes) attempts.push({ mimeType });
  return attempts;
}

/**
 * Android "Open with…": `ACTION_VIEW` on a `content://` URI for the file.
 *
 * With `app` set and its activity known, the first attempts name that
 * activity ("Open in COROS"); a rejection (app not installed, activity renamed
 * in an update, filter mismatch) falls through to the untargeted intent, which
 * shows Android's own "Open with" list. No package-visibility `<queries>`
 * entry is needed for this, because nothing is queried: the intent is started
 * and the failure caught.
 */
export async function openWith(file: File, format: HandoffFormat, app?: WatchAppId): Promise<OpenWithResult> {
  if (currentPlatform() !== 'android') {
    throw new Error('"Open with" is Android only; use shareFile on iOS');
  }
  const contentUri = await getContentUriAsync(file.uri);
  const attempts = openWithAttempts(format, app);
  let lastError = 'nothing tried';
  for (const attempt of attempts) {
    try {
      await IntentLauncher.startActivityAsync(ACTION_VIEW, {
        data: contentUri,
        type: attempt.mimeType,
        flags: FLAG_GRANT_READ_URI_PERMISSION,
        ...(attempt.target ?? {}),
      });
      return { kind: 'launched', attempt };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }
  return { kind: 'no-handler', tried: attempts, lastError };
}

export type SaveResult =
  /** Written through the Storage Access Framework; `uri` is the new document. */
  | { kind: 'saved'; uri: string }
  | { kind: 'cancelled' }
  /** iOS: the share sheet was shown, where "Save to Files" lives; nothing more is known. */
  | { kind: 'share-sheet-shown' };

/** Both platforms' pickers reject with "… cancelled by the user". */
function isPickerCancellation(error: unknown): boolean {
  return error instanceof Error && /cancell?ed/i.test(error.message);
}

/**
 * Save a copy where the hiker chooses, for vendor apps that only import from
 * their own file picker (Suunto, Huawei Health, Samsung Health).
 *
 * Android: the hiker picks a folder, and the file is created in it through
 * SAF, so no storage permission is involved. iOS: the share sheet, whose
 * "Save to Files" entry does the same job.
 */
export async function saveToDevice(file: File, format: HandoffFormat): Promise<SaveResult> {
  if (currentPlatform() === 'ios') {
    await shareFile(file, format);
    return { kind: 'share-sheet-shown' };
  }
  let folder: Directory;
  try {
    folder = await Directory.pickDirectoryAsync();
  } catch (error) {
    if (isPickerCancellation(error)) return { kind: 'cancelled' };
    throw error;
  }
  const saved = folder.createFile(file.name, FORMAT_TYPES[format].shareMimeType);
  await saved.write(await file.bytes());
  return { kind: 'saved', uri: saved.uri };
}
