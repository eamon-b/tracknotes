/**
 * The app-link rule: a shared-plan URL on the site becomes the shared-plan
 * route, a file URL from "Open with" is kept from the router, and nothing else
 * is touched — in particular not `tracknotes://` deep links.
 */

import { appPathForIncomingUrl, isFileUrl, sharedPlanIdFromUrl } from '../app-links';
import { redirectSystemPath } from '../../../app/+native-intent';

const ID = 'AbC-123_xyzAbC-123_xyz';

describe('sharedPlanIdFromUrl', () => {
  it('reads the share id from the link the API mints', () => {
    expect(sharedPlanIdFromUrl(`https://tracknotes.info/shared-plan.html?s=${ID}`)).toBe(ID);
  });

  it('accepts the bare path', () => {
    expect(sharedPlanIdFromUrl(`/shared-plan.html?s=${ID}`)).toBe(ID);
  });

  it('ignores other query parameters and a fragment', () => {
    expect(sharedPlanIdFromUrl(`https://tracknotes.info/shared-plan.html?utm=x&s=${ID}#days`)).toBe(
      ID,
    );
  });

  it.each([
    ['another host', `https://example.com/shared-plan.html?s=${ID}`],
    ['a lookalike host', `https://tracknotes.info.example.com/shared-plan.html?s=${ID}`],
    ['plain http', `http://tracknotes.info/shared-plan.html?s=${ID}`],
    ['another page', `https://tracknotes.info/plan.html?s=${ID}`],
    ['no share id', 'https://tracknotes.info/shared-plan.html'],
    ['an empty share id', 'https://tracknotes.info/shared-plan.html?s='],
    ['a share id with a slash', 'https://tracknotes.info/shared-plan.html?s=a%2Fb'],
    ['a deep link', `tracknotes://plan/${ID}`],
    ['a content URI', 'content://com.android.providers/document/msf%3A1'],
    ['nonsense', '::not a url::'],
  ])('is null for %s', (_label, url) => {
    expect(sharedPlanIdFromUrl(url)).toBeNull();
  });
});

describe('appPathForIncomingUrl', () => {
  it('routes a shared-plan link to the shared-plan screen', () => {
    expect(appPathForIncomingUrl(`https://tracknotes.info/shared-plan.html?s=${ID}`)).toBe(
      `/plan/${ID}`,
    );
  });

  it.each([
    `tracknotes://plan/${ID}`,
    'tracknotes://guide/aawt/resupply',
    'https://tracknotes.info/',
  ])('passes %s through unchanged', (url) => {
    expect(appPathForIncomingUrl(url)).toBe(url);
  });
});

describe('+native-intent redirectSystemPath', () => {
  it('applies the rule to launch and running URLs alike', () => {
    const url = `https://tracknotes.info/shared-plan.html?s=${ID}`;
    expect(redirectSystemPath({ path: url, initial: true })).toBe(`/plan/${ID}`);
    expect(redirectSystemPath({ path: url, initial: false })).toBe(`/plan/${ID}`);
  });

  it.each([
    'content://com.android.externalstorage.documents/document/primary%3Atrail.gpx',
    'file:///data/user/0/com.tracknotes.app/cache/trail.gpx',
    'FILE:///tmp/Trail.GPX',
  ])('keeps the file URL %s from the router', (url) => {
    expect(isFileUrl(url)).toBe(true);
    expect(redirectSystemPath({ path: url, initial: true })).toBe('/');
    // Null: the running app stays on the screen it is on.
    expect(redirectSystemPath({ path: url, initial: false })).toBeNull();
  });
});
