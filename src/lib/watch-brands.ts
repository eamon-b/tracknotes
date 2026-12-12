/**
 * The watch brands the export screen offers, and what each one's hiker still
 * has to do after Tracknotes hands the file over (spec: `plans/watch-export.md`
 * sections 2 and 5 "1e"). One table, shared by the web dialog and the phone's
 * export screen, so the two cannot give different instructions.
 *
 * No vendor lets an app push a route to a watch without a partner agreement,
 * so every path ends in the vendor's own phone app or website. The steps are
 * the taps that remain there.
 *
 * **Nothing here has been loaded on a watch by us yet.** Every brand is
 * `testedByUs: false`, the steps come from the vendors' documentation and
 * users' reports (`plans/watch-export/research-*.md`), and a UI shows
 * `watchBrandTestedNote(brand)` beside them. A brand's flag is set, and its
 * copy revised, only after its device test (`plans/watch-export.md` section 6).
 *
 * The brand also names the `WATCH_PRESETS` row whose figures are the initial
 * values of the screen's editable budget fields. The hiker picks the brand; it
 * is never guessed from installed apps, and it is kept once per device (the
 * web's `tracknotes:watch-export` storage key, the phone's `plan-inputs-store`
 * outside `byTrail`; shape and scrubber in `watch-prefs`), not in the synced
 * `PlanDocument`.
 *
 * Plain data and strings: no DOM, no Node.
 */

import type { WatchFormat } from './watch-export';
import type { WatchPresetId } from './watch-route';

export type WatchBrandId =
  'garmin' | 'coros' | 'suunto' | 'polar' | 'apple-watch' | 'samsung' | 'amazfit' | 'huawei' | 'other';

/** How the file gets from the phone to the vendor's app, which orders the phone's hand-off buttons. */
export type WatchHandoff = 'open-with' | 'share' | 'save-then-import' | 'website';

export interface WatchBrand {
  id: WatchBrandId;
  /** The brand as the picker lists it. */
  label: string;
  /** The vendor's phone app or site the file goes to, when there is one. */
  app?: string;
  /** The `WATCH_PRESETS` row that fills the budget fields when this brand is picked. */
  preset: WatchPresetId;
  /** Formats offered, the default first. GPX for every brand; FIT for Garmin only. */
  formats: readonly WatchFormat[];
  /** The usual way in on each platform. */
  handoff: { android: WatchHandoff; ios: WatchHandoff };
  /** Whether we have loaded a Tracknotes file on one of this brand's watches. */
  testedByUs: boolean;
  /** The taps that remain after the hand-off, in order. */
  steps: readonly string[];
  /** What to do when that path fails or is not offered. */
  fallback?: string;
  /** Garmin only: the steps for the FIT file. */
  fitSteps?: readonly string[];
  /** Which models take a route and which do not, and what the watch does to the file. */
  models?: string;
}

export const WATCH_BRANDS: Record<WatchBrandId, WatchBrand> = {
  garmin: {
    id: 'garmin',
    label: 'Garmin',
    app: 'Garmin Connect',
    preset: 'garmin',
    formats: ['gpx', 'fit'],
    handoff: { android: 'open-with', ios: 'share' },
    testedByUs: false,
    steps: [
      'Open the file with Garmin Connect.',
      'Pick a course type, such as Hiking, and save the course.',
      'Send the course to your watch, then sync.',
    ],
    fallback:
      'If Garmin Connect is not offered, import the file on the Garmin Connect website: Training & Planning > Courses > Import. It works in a phone browser too.',
    fitSteps: [
      'Connect the watch to a computer with its USB cable.',
      'Copy the .fit file into the watch’s GARMIN/NewFiles folder.',
      'Eject and unplug the watch. The course is listed under Courses.',
    ],
    models:
      'Older Garmin watches keep 50 waypoints on a course and newer ones 200. A waypoint is kept only where it lies on the course, which is where Tracknotes puts each one.',
  },
  coros: {
    id: 'coros',
    label: 'COROS',
    app: 'COROS',
    preset: 'coros',
    formats: ['gpx'],
    handoff: { android: 'open-with', ios: 'share' },
    testedByUs: false,
    steps: [
      'Open the file with the COROS app (on an iPhone, “Copy to COROS” in the share sheet).',
      'Save the route to your Route Library.',
      'Open the route and tap Sync with your watch.',
    ],
    models: 'A COROS watch holds 10 to 30 routes, depending on the model.',
  },
  suunto: {
    id: 'suunto',
    label: 'Suunto',
    app: 'Suunto',
    preset: 'suunto',
    formats: ['gpx'],
    handoff: { android: 'save-then-import', ios: 'save-then-import' },
    testedByUs: false,
    steps: [
      'Save the file to your phone.',
      'In the Suunto app, open Map, tap +, then Import route, and pick the file.',
      'Save the route with Use in watch turned on, then sync your watch.',
    ],
    models: 'A Suunto watch holds 10 to 15 routes, depending on the model.',
  },
  polar: {
    id: 'polar',
    label: 'Polar',
    app: 'Polar Flow',
    preset: 'polar',
    formats: ['gpx'],
    handoff: { android: 'website', ios: 'website' },
    testedByUs: false,
    steps: [
      'Save the file.',
      'On flow.polar.com, open Favorites, choose Import route, and pick the file.',
      'In the Polar Flow app, add the favourite to your watch, then sync.',
    ],
    models:
      'Polar reduces a route to 1,500 points on the Grit X2, Vantage V3 and M3, and to 500 on older watches. It probably drops waypoints.',
  },
  'apple-watch': {
    id: 'apple-watch',
    label: 'Apple Watch',
    preset: 'other',
    formats: ['gpx'],
    handoff: { android: 'share', ios: 'share' },
    testedByUs: false,
    steps: [
      'Apple Watch has no route import of its own, so you need an app that has one: WorkOutDoors, Footpath or Gaia GPS.',
      'Share the file to that app on your iPhone.',
      'Send the route to the watch from that app.',
    ],
    fallback: 'If the app is not in the share sheet, save the file to Files and import it from inside the app.',
  },
  samsung: {
    id: 'samsung',
    label: 'Samsung Galaxy Watch',
    app: 'Samsung Health',
    preset: 'other',
    formats: ['gpx'],
    handoff: { android: 'save-then-import', ios: 'save-then-import' },
    testedByUs: false,
    steps: [
      'Save the file to your phone.',
      'In Samsung Health, open the Exercise tile, choose Hiking, then Route target > Select route > Import GPX files.',
      'Pick the file. The route is then followed on the watch.',
    ],
    models:
      'Samsung says only the Galaxy Watch Ultra and Watch5 Pro follow a GPX route. Other Galaxy Watches need another app, such as Komoot.',
  },
  amazfit: {
    id: 'amazfit',
    label: 'Amazfit',
    app: 'Zepp',
    preset: 'other',
    formats: ['gpx'],
    handoff: { android: 'open-with', ios: 'share' },
    testedByUs: false,
    steps: ['Open the file with the Zepp app.', 'Tap Save track.', 'Tap Send to watch.'],
    models:
      'Route import is on the T-Rex series, Falcon, Cheetah, GTR 4, GTS 4, Balance and newer Active and Bip watches, depending on firmware.',
  },
  huawei: {
    id: 'huawei',
    label: 'Huawei',
    app: 'Huawei Health',
    preset: 'other',
    formats: ['gpx'],
    handoff: { android: 'save-then-import', ios: 'save-then-import' },
    testedByUs: false,
    steps: [
      'Save the file to your phone.',
      'In Huawei Health, open Me > My route > Import route, and pick the file.',
      'Open the route’s menu and choose Send to wearable.',
    ],
  },
  other: {
    id: 'other',
    label: 'Other watch',
    preset: 'other',
    formats: ['gpx'],
    handoff: { android: 'open-with', ios: 'share' },
    testedByUs: false,
    steps: [
      'Open or share the file to your watch’s phone app, if it takes GPX routes.',
      'Otherwise save the file and import it from inside that app.',
    ],
    fallback:
      'A watch with no route import of its own may still follow the route through an app such as Komoot, which imports GPX files.',
  },
};

/** The picker's order: Garmin, then COROS, Suunto and Polar, then the rest. */
export const WATCH_BRAND_ORDER: readonly WatchBrandId[] = [
  'garmin',
  'coros',
  'suunto',
  'polar',
  'apple-watch',
  'samsung',
  'amazfit',
  'huawei',
  'other',
];

/** Watches with no way to follow an imported route, said plainly so nobody hunts for one. */
export const UNSUPPORTED_WATCHES: readonly { label: string; note: string }[] = [
  {
    label: 'Google Pixel Watch',
    note: 'No route import of its own. A Wear OS app that reads GPX, such as Komoot, can follow the route.',
  },
  { label: 'Wahoo ELEMNT RIVAL', note: 'Does not follow a route.' },
  { label: 'Xiaomi watches', note: 'No route import that we could find.' },
];

/** The wording a UI puts beside a brand's steps until we have tested that brand ourselves. */
export const WATCH_NOT_TESTED_NOTE =
  'Not yet tested by us: these steps come from the maker’s instructions and other hikers’ reports.';

/** The note to show beside a brand's instructions, or null once that brand has been device-tested. */
export function watchBrandTestedNote(brand: Pick<WatchBrand, 'testedByUs'>): string | null {
  return brand.testedByUs ? null : WATCH_NOT_TESTED_NOTE;
}

/** Whether the id is one of ours (a stored per-device preference is untrusted). */
export function isWatchBrandId(value: unknown): value is WatchBrandId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(WATCH_BRANDS, value);
}
