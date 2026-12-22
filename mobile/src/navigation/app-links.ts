/**
 * App links: web site URLs that open in Tracknotes rather than the browser.
 *
 * The only one is a shared plan, `https://tracknotes.info/shared-plan.html?s=<shareId>`,
 * which the comments API mints (`workers/comments-api/src/plans.ts` `shareUrl`).
 * Three pieces have to agree on it:
 *
 * - `app.json` claims it: `ios.associatedDomains` (`applinks:tracknotes.info`)
 *   and an Android `https` intent filter with `autoVerify` on that host and path.
 * - The site proves the claim: `public/.well-known/apple-app-site-association`
 *   and `public/.well-known/assetlinks.json` (checked against this file and
 *   `app.json` by `src/web/app-links.test.ts`).
 * - This module turns the URL into the route that shows it, `/plan/<shareId>`,
 *   the same screen `tracknotes://plan/<shareId>` reaches. `app/+native-intent.tsx`
 *   calls it from Expo Router's `redirectSystemPath`, which sees every incoming
 *   URL (deep links, app links, and the `content://`/`file://` URLs of "Open
 *   with", which it keeps from the router: {@link isFileUrl}); anything it does
 *   not recognise is handed back unchanged.
 *
 * Pure (no React Native imports), so the rule is testable from a string.
 */

/** The site's host, as the API's `SITE_BASE` names it. */
export const APP_LINK_HOST = 'tracknotes.info';

/** The shared-plan page's path on the site. */
export const SHARED_PLAN_PATH = '/shared-plan.html';

/** A share id as `generateShareId` makes it: base64url, no padding. */
const SHARE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The share id of a shared-plan link to the site, or null for any other URL.
 *
 * Accepts the full `https://` URL the OS delivers and, defensively, the bare
 * `/shared-plan.html?s=…` path. A missing or malformed `s` is null, so the
 * route is never built from something that cannot be a share id.
 */
export function sharedPlanIdFromUrl(url: string): string | null {
  // Parsed by hand: React Native's own `URL` implements neither `hostname` nor
  // `searchParams`, and Jest's Node `URL` would hide that.
  const noFragment = url.split('#')[0];
  const q = noFragment.indexOf('?');
  const base = q < 0 ? noFragment : noFragment.slice(0, q);
  const query = q < 0 ? '' : noFragment.slice(q + 1);
  const origin = `https://${APP_LINK_HOST}`;
  const path = base.toLowerCase().startsWith(origin) ? base.slice(origin.length) : base;
  if (path !== SHARED_PLAN_PATH) return null;
  for (const pair of query.split('&')) {
    const eq = pair.indexOf('=');
    if (eq < 0 || pair.slice(0, eq) !== 's') continue;
    const id = pair.slice(eq + 1);
    return SHARE_ID.test(id) ? id : null;
  }
  return null;
}

/**
 * Where Expo Router should go for an incoming URL: `/plan/<shareId>` for a
 * shared-plan link, otherwise the URL itself, untouched.
 */
export function appPathForIncomingUrl(url: string): string {
  const id = sharedPlanIdFromUrl(url);
  return id == null ? url : `/plan/${id}`;
}

/**
 * Whether an incoming URL names a file ("Open with", the share sheet) rather
 * than a screen. Those belong to `features/import/incoming-file`.
 */
export function isFileUrl(url: string): boolean {
  return /^\s*(content|file):/i.test(url);
}
