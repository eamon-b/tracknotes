/**
 * Handing a route file (GPX or FIT) from the app to a watch maker's phone app.
 *
 * There are three ways out of the app, and a maker's app answers only some:
 *
 *  - **Share**: the OS share sheet (`expo-sharing`). Android `ACTION_SEND`;
 *    iOS `UIActivityViewController`, where the entry is "Copy to <app>" or
 *    "Save to Files".
 *  - **Open with** (Android only): `ACTION_VIEW` on a `content://` URI with
 *    read permission granted (the app's own `modules/watch-handoff`). This is
 *    what a file manager sends, and it is the only intent several makers' apps
 *    import from.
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
 * what is Android-specific and read off an installed app (`WATCH_APP_PACKAGES`).
 */

import { Directory, type File } from 'expo-file-system';
// The object API has no content-URI accessor in expo-file-system 58; the legacy
// entry point still exports the one function that wraps the file in the
// module's own FileProvider (`<applicationId>.FileSystemFileProvider`).
import { getContentUriAsync } from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import { WATCH_BRANDS, type WatchBrandId } from '@lib/watch-brands';
import { WATCH_FORMATS, type WatchFormat } from '@lib/watch-export';
import { VIEW_NO_HANDLER, viewFile } from '../../../modules/watch-handoff';

export type HandoffPlatform = 'android' | 'ios';

/**
 * The Android package of a maker's app, for the brands where "Open with" can
 * go straight to it, and the formats that app has been seen to import that
 * way (COROS 4.12.8 imports a GPX from `ACTION_VIEW`; handed a FIT it opens
 * an empty map). The intent is confined to the package and Android picks the
 * activity, so an update that renames the activity does not break it; a
 * brand not listed gets Android's own list of apps.
 */
export const WATCH_APP_PACKAGES: Partial<
  Record<WatchBrandId, { packageName: string; formats: readonly WatchFormat[] }>
> = {
  coros: { packageName: 'com.yf.smart.coros.dist', formats: ['gpx'] },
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
 * Android gets all three, because no single one reaches every maker's app,
 * less "Open with" when there is no intent worth sending for the format
 * (`openWithAttempts`: a FIT, which Android can only offer to every app that
 * takes arbitrary bytes). The
 * brand's usual way in (`WATCH_BRANDS[brand].handoff.android`) goes first, so
 * a brand whose app only imports from its own picker, or only its website,
 * starts with Save. iOS has only the share sheet: "Copy to <app>" and "Save to
 * Files" are both entries in it, so a separate Save button would open the same
 * sheet.
 */
export function handoffActions(
  platform: HandoffPlatform,
  brand?: WatchBrandId,
  format?: WatchFormat,
): readonly HandoffAction[] {
  if (platform === 'ios') return ['share'];
  const usual = brand ? WATCH_BRANDS[brand].handoff.android : 'open-with';
  const ordered: HandoffAction[] =
    usual === 'share'
      ? ['share', 'open-with', 'save']
      : usual === 'save-then-import' || usual === 'website'
        ? ['save', 'open-with', 'share']
        : ['open-with', 'share', 'save'];
  if (format && openWithAttempts(format, brand).length === 0) {
    return ordered.filter((action) => action !== 'open-with');
  }
  return ordered;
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
  /** Set when the intent was confined to one app; absent for Android's list of apps. */
  packageName?: string;
}

export type OpenWithResult =
  /** An activity was started with this intent; whether it imported the file is unknown. */
  | { kind: 'launched'; attempt: OpenWithAttempt }
  /** No other app on the phone takes any of the intents tried. */
  | { kind: 'no-handler'; tried: readonly OpenWithAttempt[] }
  /** Android refused an intent for some other reason; nothing after it was tried. */
  | { kind: 'failed'; attempt: OpenWithAttempt; code: string; message: string };

/**
 * The intents `openWith` tries, in order: the brand's app first, where it is
 * known to import this format, then Android's list per MIME type, where the
 * format is one Android can find readers for (`WATCH_FORMATS[format].openWith`).
 * Empty when neither applies: there is then no "Open with" to offer.
 */
export function openWithAttempts(format: WatchFormat, brand?: WatchBrandId): OpenWithAttempt[] {
  const info = WATCH_FORMATS[format];
  const attempts: OpenWithAttempt[] = [];
  const app = brand ? WATCH_APP_PACKAGES[brand] : undefined;
  if (app && app.formats.includes(format)) {
    // With no type of its own to view under, a file goes to a named app under its own type.
    const types = info.viewMimeTypes.length > 0 ? info.viewMimeTypes : [info.mimeType];
    for (const mimeType of types) attempts.push({ mimeType, packageName: app.packageName });
  }
  if (info.openWith) for (const mimeType of info.viewMimeTypes) attempts.push({ mimeType });
  return attempts;
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code ? code : 'ERR_UNKNOWN';
}

/**
 * Android "Open with…": `ACTION_VIEW` on a `content://` URI for the file.
 *
 * With a brand whose app is known, the first attempts are confined to that
 * app ("open in COROS"); when it is not installed, or takes no such file, the
 * next attempt is Android's list of the other apps that do. Tracknotes opens
 * GPX files itself, so the native module leaves it out of that list: without
 * that, a phone with no other GPX app would open the file in Tracknotes.
 *
 * Only "no other app takes this" moves on to the next attempt. Any other
 * rejection is returned as `failed`, with Android's own code and message.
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
  for (const attempt of attempts) {
    try {
      await viewFile(contentUri, attempt.mimeType, {
        ...(attempt.packageName ? { packageName: attempt.packageName } : {}),
        title: `Open ${file.name} with`,
      });
      return { kind: 'launched', attempt };
    } catch (error) {
      const code = errorCode(error);
      if (code === VIEW_NO_HANDLER) continue;
      const message = error instanceof Error && error.message ? error.message : String(error);
      return { kind: 'failed', attempt, code, message };
    }
  }
  return { kind: 'no-handler', tried: attempts };
}

export type SaveResult =
  /** Written through the Storage Access Framework; `uri` is the new document, `name` what it is called there. */
  | { kind: 'saved'; uri: string; name: string }
  | { kind: 'cancelled' }
  /** iOS: the share sheet was shown, where "Save to Files" lives; nothing more is known. */
  | { kind: 'share-sheet-shown' };

/**
 * What to tell the hiker before Android's folder picker opens: the picker
 * refuses the Download folder itself (and the storage root) with "Can't use
 * this folder", which reads as a dead end without it.
 */
export const SAVE_FOLDER_HINT =
  'Save to device asks for a folder. Pick or create one, such as Download/Tracknotes: Android does not allow the Download folder itself.';

/** Both platforms' pickers reject with "… cancelled by the user". */
function isPickerCancellation(error: unknown): boolean {
  return error instanceof Error && /cancell?ed/i.test(error.message);
}

/**
 * A document's name read off its URI, or null when the URI does not carry
 * one. Android's own storage provider (internal storage, SD cards) uses the
 * path as the document id, so the last segment is the name; a cloud
 * provider's id is opaque.
 */
export function documentNameFromUri(uri: string): string | null {
  let tail = uri.slice(uri.lastIndexOf('/') + 1);
  try {
    tail = decodeURIComponent(tail);
  } catch {
    return null;
  }
  const name = tail.slice(Math.max(tail.lastIndexOf('/'), tail.lastIndexOf(':')) + 1);
  return name || null;
}

/**
 * `fileName`, or `stem-2.ext`, `stem-3.ext`… when the folder already has that
 * name. Left to the provider, a second `day-3.gpx` becomes `day-3.gpx (1)`,
 * which no app reads as a GPX.
 */
export function uniqueFileName(fileName: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((name) => name.toLowerCase()));
  if (!used.has(fileName.toLowerCase())) return fileName;
  const dot = fileName.lastIndexOf('.');
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : '';
  for (let n = 2; ; n++) {
    const candidate = `${stem}-${n}${ext}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

/** The names already in a picked folder, as far as its URIs give them; none when it cannot be listed. */
function namesIn(folder: Directory): string[] {
  try {
    return folder
      .list()
      .map((entry) => documentNameFromUri(entry.uri))
      .filter((name): name is string => name !== null);
  } catch {
    return [];
  }
}

/**
 * Save a copy where the hiker chooses, for makers' apps that only import from
 * their own file picker (Suunto, Huawei Health, Samsung Health) or a website
 * (Polar Flow).
 *
 * Android: the hiker picks a folder, and the file is created in it through
 * SAF, so no storage permission is involved. A name the folder already has
 * gets a number before the extension. The result's `name` is the one the
 * document ended up with where its URI says (a provider may still rename it),
 * otherwise the one asked for. iOS: the share sheet, whose "Save to Files"
 * entry does the same job.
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
  const asked = uniqueFileName(file.name, namesIn(folder));
  const saved = folder.createFile(asked, WATCH_FORMATS[format].mimeType);
  await saved.write(await file.bytes());
  // Trust the URI's name only when it is recognisably this file's.
  const stem = asked.slice(0, asked.lastIndexOf('.'));
  const fromUri = documentNameFromUri(saved.uri);
  const name = fromUri && fromUri.startsWith(stem) ? fromUri : asked;
  return { kind: 'saved', uri: saved.uri, name };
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
    return `No other app on this phone opens ${format.toUpperCase()} files this way. Try Share or Save to device.`;
  }
  if (result.kind === 'failed') {
    return `Android did not open the file (${result.code}): ${result.message}`;
  }
  // Confined to one app, the app is known. Android's list resolves the same
  // whether an app took the file or the hiker closed the list, so that line
  // claims neither.
  const app = result.attempt.packageName && brand ? WATCH_BRANDS[brand].app : undefined;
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

/**
 * Run one action on one file and say what is known about it. Throws, with the
 * line to show, when Android refused the intent for a reason other than there
 * being no app for it.
 */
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
    const result = await openWith(file, format, brand);
    const text = openWithResultText(result, format, brand);
    if (result.kind === 'failed') throw new Error(text);
    return text;
  }
  return saveResultText(await saveToDevice(file, format));
}
