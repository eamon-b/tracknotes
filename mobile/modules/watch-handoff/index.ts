/**
 * The app's own native module for "Open with" (Android only): `ACTION_VIEW`
 * on a `content://` URI with read permission granted, either confined to one
 * app's package or through Android's chooser with Tracknotes' own activities
 * left out (`android/…/WatchHandoffModule.kt`).
 *
 * It is a local Expo module: autolinked from `mobile/modules/`, so it is in a
 * build only after `npx expo prebuild`, and absent on iOS.
 */

import { requireOptionalNativeModule } from 'expo';

/** The rejection code when no other app takes the intent. */
export const VIEW_NO_HANDLER = 'ERR_NO_HANDLER';
/** The code `viewFile` throws with when the build has no such module (iOS, or a build made before it). */
export const VIEW_UNAVAILABLE = 'ERR_UNAVAILABLE';

export interface ViewFileOptions {
  /** Confine the intent to this app; Android picks its activity. Absent: the chooser. */
  packageName?: string;
  /** The chooser's title. */
  title?: string;
}

interface WatchHandoffNativeModule {
  viewFile(
    uri: string,
    mimeType: string,
    packageName: string | null,
    title: string | null,
  ): Promise<{ chooser: boolean }>;
}

/**
 * Start another app's activity on the file. Resolves once Android has started
 * it (`chooser`: Android's list was shown, not one app), which says nothing
 * about what that app did. Rejects with an error whose `code` is
 * {@link VIEW_NO_HANDLER} when no other app takes it, and another code for any
 * other failure.
 */
export async function viewFile(
  contentUri: string,
  mimeType: string,
  options: ViewFileOptions = {},
): Promise<{ chooser: boolean }> {
  const native = requireOptionalNativeModule<WatchHandoffNativeModule>('WatchHandoff');
  if (!native) {
    throw Object.assign(new Error('This build of the app cannot open a file in another app.'), {
      code: VIEW_UNAVAILABLE,
    });
  }
  return native.viewFile(contentUri, mimeType, options.packageName ?? null, options.title ?? null);
}
