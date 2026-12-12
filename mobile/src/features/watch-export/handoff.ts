/**
 * Handing a route file (GPX or FIT) from the app to a watch maker's phone app.
 *
 * There are three ways out of the app, and a maker's app answers only some:
 *
 *  - **Share**: the OS share sheet (`expo-sharing`). Android `ACTION_SEND`;
 *    iOS `UIActivityViewController`, where the entry is "Copy to <app>" or
 *    "Save to Files".
 *  - **Open with** (Android only): `ACTION_VIEW` on a `content://` URI with
 *    read permission granted (`expo-intent-launcher`). This is what a file
 *    manager sends, and it is the only intent several makers' apps import from.
 *  - **Save to device**: the Storage Access Framework on Android, the share
 *    sheet's "Save to Files" on iOS, for apps that only have an in-app picker.
 *
 * Nothing here reports "sent": none of the three tells the caller whether the
 * other app imported the file, so the outcome types and their wording
 * (`openWithResultText` and friends) say what was launched and never what
 * arrived.
 *
 * Which action comes first for a brand is `@lib/watch-brands`' `handoff`, and
 * the types a format travels under are `@lib/watch-export` `WATCH_FORMATS`
 * (`mimeType`, `viewMimeTypes`, `uti`). The only brand knowledge kept here is
 * what is Android-specific and read off an installed app (`WATCH_APP_TARGETS`).
 */

import { Directory, type File } from 'expo-file-system';
// The object API has no content-URI accessor in expo-file-system 58; the legacy
// entry point still exports the one function that wraps the file in the
// module's own FileProvider (`<applicationId>.FileSystemFileProvider`).
import { getContentUriAsync } from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import { WATCH_BRANDS, type WatchBrandId } from '@lib/watch-brands';
import { WATCH_FORMATS, type WatchFormat } from '@lib/watch-export';

export type HandoffPlatform = 'android' | 'ios';

/** `Intent.FLAG_GRANT_READ_URI_PERMISSION`. */
export const FLAG_GRANT_READ_URI_PERMISSION = 0x00000001;
const ACTION_VIEW = 'android.intent.action.VIEW';

/**
 * The exported activity that takes `ACTION_VIEW` for a route file, for the
 * brands where it has been read off an installed copy of the app (COROS
 * 4.12.8). `expo-intent-launcher` can only target a component (package and
 * class), not a bare package, so "open in that app" needs the class; a brand
 * not listed gets Android's own "Open with" list.
 */
export const WATCH_APP_TARGETS: Partial<
  Record<WatchBrandId, { packageName: string; className: string }>
> = {
  coros: {
    packageName: 'com.yf.smart.coros.dist',
    className: 'com.yf.smart.weloopx.module.explore.ExploreDetailActivity',
  },
};

export type HandoffAction = 'open-with' | 'share' | 'save';

export const HANDOFF_ACTION_LABELS: Record<HandoffAction, string> = {
  'open-with': 'Open with…',
  share: 'Share',
  save: 'Save to device',
};

/**
 * The actions to offer, first choice first.
 *
 * Android gets all three, because no single one reaches every maker's app; the
 * brand's usual way in (`WATCH_BRANDS[brand].handoff.android`) goes first, so
 * a brand whose app only imports from its own picker, or only its website,
 * starts with Save. iOS has only the share sheet: "Copy to <app>" and "Save to
 * Files" are both entries in it, so a separate Save button would open the same
 * sheet.
 */
export function handoffActions(
  platform: HandoffPlatform,
  brand?: WatchBrandId,
): readonly HandoffAction[] {
  if (platform === 'ios') return ['share'];
  const usual = brand ? WATCH_BRANDS[brand].handoff.android : 'open-with';
  if (usual === 'share') return ['share', 'open-with', 'save'];
  if (usual === 'save-then-import' || usual === 'website') return ['save', 'open-with', 'share'];
  return ['open-with', 'share', 'save'];
}

/** The platform the hand-off runs on; throws on one with no hand-off (web). */
export function handoffPlatform(): HandoffPlatform {
  if (Platform.OS === 'android' || Platform.OS === 'ios') return Platform.OS;
  throw new Error(`File hand-off is not available on ${Platform.OS}`);
}

/**
 * Open the OS share sheet on the file.
 *
 * Resolves when the sheet closes; `expo-sharing` does not say whether a target
 * was chosen, so there is no result.
 */
export async function shareFile(file: File, format: WatchFormat): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('Sharing is not available on this device');
  }
  const type = WATCH_FORMATS[format];
  await Sharing.shareAsync(file.uri, {
    mimeType: type.mimeType,
    // With no identifier iOS keeps the file's own extension, which is the
    // right answer for .fit.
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

/** The intents `openWith` tries, in order: the brand's app first, then the open list per MIME type. */
export function openWithAttempts(format: WatchFormat, brand?: WatchBrandId): OpenWithAttempt[] {
  const mimeTypes = WATCH_FORMATS[format].viewMimeTypes;
  const attempts: OpenWithAttempt[] = [];
  const target = brand ? WATCH_APP_TARGETS[brand] : undefined;
  if (target) for (const mimeType of mimeTypes) attempts.push({ mimeType, target });
  for (const mimeType of mimeTypes) attempts.push({ mimeType });
  return attempts;
}

/**
 * Android "Open with…": `ACTION_VIEW` on a `content://` URI for the file.
 *
 * With a brand whose activity is known, the first attempts name that activity
 * ("open in COROS"); a rejection (app not installed, activity renamed in an
 * update, filter mismatch) falls through to the untargeted intent, which shows
 * Android's own "Open with" list. No package-visibility `<queries>` entry is
 * needed for this, because nothing is queried: the intent is started and the
 * failure caught.
 */
export async function openWith(
  file: File,
  format: WatchFormat,
  brand?: WatchBrandId,
): Promise<OpenWithResult> {
  if (handoffPlatform() !== 'android') {
    throw new Error('"Open with" is Android only; use shareFile on iOS');
  }
  const contentUri = await getContentUriAsync(file.uri);
  const attempts = openWithAttempts(format, brand);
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
  | { kind: 'saved'; uri: string; name: string }
  | { kind: 'cancelled' }
  /** iOS: the share sheet was shown, where "Save to Files" lives; nothing more is known. */
  | { kind: 'share-sheet-shown' };

/** Both platforms' pickers reject with "… cancelled by the user". */
function isPickerCancellation(error: unknown): boolean {
  return error instanceof Error && /cancell?ed/i.test(error.message);
}

/**
 * Save a copy where the hiker chooses, for makers' apps that only import from
 * their own file picker (Suunto, Huawei Health, Samsung Health) or a website
 * (Polar Flow).
 *
 * Android: the hiker picks a folder, and the file is created in it through
 * SAF, so no storage permission is involved. iOS: the share sheet, whose
 * "Save to Files" entry does the same job.
 */
export async function saveToDevice(file: File, format: WatchFormat): Promise<SaveResult> {
  if (handoffPlatform() === 'ios') {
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
  const saved = folder.createFile(file.name, WATCH_FORMATS[format].mimeType);
  await saved.write(await file.bytes());
  return { kind: 'saved', uri: saved.uri, name: file.name };
}

// ---------------------------------------------------------------------------
// What the screen says afterwards: only what this layer knows
// ---------------------------------------------------------------------------

const UNSEEN = 'Tracknotes cannot see whether it imported the file.';

/** The line under the buttons after "Open with…". */
export function openWithResultText(
  result: OpenWithResult,
  format: WatchFormat,
  brand?: WatchBrandId,
): string {
  if (result.kind === 'no-handler') {
    return `No app on this phone opens ${format.toUpperCase()} files.`;
  }
  // A named activity was started, so the app is known. The untargeted intent
  // resolves the same whether an app took it or the hiker closed Android's
  // list, so that line claims neither.
  const app = result.attempt.target && brand ? WATCH_BRANDS[brand].app : undefined;
  return app
    ? `Opened in ${app}. ${UNSEEN}`
    : 'Passed to Android to open in another app. Tracknotes cannot see which app took it, or whether it imported the file.';
}

/** The line after the share sheet closes; it does not say whether anything was picked. */
export const SHARE_RESULT_TEXT =
  'The share sheet closed. Tracknotes cannot see whether an app took the file.';

/** The line after "Save to device". */
export function saveResultText(result: SaveResult): string {
  if (result.kind === 'saved') return `Saved ${result.name} to the folder you picked.`;
  if (result.kind === 'cancelled') return 'Not saved: no folder was picked.';
  return SHARE_RESULT_TEXT;
}

/** Run one action on one file and say what is known about it. */
export async function runHandoff(
  action: HandoffAction,
  file: File,
  format: WatchFormat,
  brand?: WatchBrandId,
): Promise<string> {
  if (action === 'share') {
    await shareFile(file, format);
    return SHARE_RESULT_TEXT;
  }
  if (action === 'open-with') {
    return openWithResultText(await openWith(file, format, brand), format, brand);
  }
  return saveResultText(await saveToDevice(file, format));
}
