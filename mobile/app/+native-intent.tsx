/**
 * Expo Router's hook on every URL the OS hands the app, before it is routed.
 *
 * A shared-plan link to the site (`https://tracknotes.info/shared-plan.html?s=…`,
 * claimed in `app.json`) becomes `/plan/<shareId>`; every other URL, including
 * `tracknotes://` deep links and the `content://`/`file://` URLs of "Open with",
 * passes through unchanged. The rule is `src/navigation/app-links.ts`.
 */

import { appPathForIncomingUrl } from '../src/navigation/app-links';

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  return appPathForIncomingUrl(path);
}
