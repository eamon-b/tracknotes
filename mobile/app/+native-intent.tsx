/**
 * Expo Router's hook on every URL the OS hands the app, before it is routed.
 *
 * A shared-plan link to the site (`https://tracknotes.info/shared-plan.html?s=…`,
 * claimed in `app.json`) becomes `/plan/<shareId>`.
 *
 * The `content://` or `file://` URL of an "Open with" names a file, not a
 * screen, so it is not routed at all: `useIncomingFile` (root layout) reads the
 * same URL and opens the import review. Handed to the router it matched
 * nothing, and its "Unmatched Route" screen took the place of the whole app: on
 * a cold start the root layout never mounted, so the file was never imported.
 *
 * Every other URL, `tracknotes://` deep links included, passes through
 * unchanged. The rules are `src/navigation/app-links.ts`.
 */

import { appPathForIncomingUrl, isFileUrl } from '../src/navigation/app-links';

export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): string | null {
  // A cold start needs a screen to begin on; a running app stays where it is.
  if (isFileUrl(path)) return initial ? '/' : null;
  return appPathForIncomingUrl(path);
}
