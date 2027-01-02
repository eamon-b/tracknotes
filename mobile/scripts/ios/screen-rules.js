// What smoke.sh expects of each screenshot, and the rules that judge one. Apart
// from the Mac tools, so that Jest can show each rule fails on a bad screen.
//
//   node screen-rules.js <screen> <text file> <grid file> [also expected...]
//
// Takes what screen-text.swift read and sampled; prints what is wrong, or nothing,
// then on a second line the link to reopen if the screen is only waiting for the network.

const fs = require('fs');

// Phrases from each screen's body, never its title alone: the header (and the
// Map | Elevation | List tabs) outlive a screen that failed to draw, and the
// Back button carries the last screen's title. `map` is a map that must be drawn.
// `online` is the link that reopens a screen that needs the network; the offline
// map has none, as its tiles are on the device and missing ones are a fault.
// Only for a screen whose test reopening repeats: 22 is about a map that was already
// open when the walk began, and a fresh one would hide that it went blank.
const SCREENS = {
  '01-guide-list': { text: ['My Guides', '\\d km'] },
  '02-guide-map-cold-link': {
    map: true,
    online: 'guide/larapinta',
    text: ['Online', 'Points of interest'],
  },
  '03-guide-elevation': { text: ['Tap to read off'] },
  '04-guide-list-pane': { text: ['Trailhead', 'Water tank'] },
  '05-plan': { text: ['Day splits', 'Tap a place to make it a stop'] },
  '06-resupply': { text: ['Longest leg', 'Heaviest food'] },
  '07-routes': { text: ['No routes yet'] },
  '08-offline-maps': { text: ['Not downloaded', 'Full-resolution track'] },
  '09-watch-export': { text: ['Pick your watch to start'] },
  '10-today': { text: ['Nothing planned for today'] },
  '11-waypoint': { text: ['Show on map', 'Comments'] },
  '12-poi': { text: ['Report a problem on OpenStreetMap'] },
  '13-waypoint-edit': { text: ['What is it', 'Save waypoint'] },
  '14-settings': { text: ['Guide updates', 'Kilometres'] },
  '15-breadcrumbs': { text: ['Recorded tracks', 'Automatic recording'] },
  '16-my-shared-routes': { text: ['This phone has no account yet'] },
  '16b-open-gpx-while-running': { text: ['Simulator sample walk', 'Save guide'] },
  '17-shared-plan-missing': { online: 'plan/no-such-plan', text: ['No such shared plan'] },
  '18-unknown-link': { text: ['open anything'], deadEnd: true },
  '19-import-gpx': { text: ['Simulator sample walk', 'Save guide'] },
  '20-open-gpx-file': { text: ['Simulator sample walk', 'Save guide'] },
  '20b-open-tracknotes-json': { text: ['Cape Brett', 'Save guide'] },
  '21-map-with-gps': {
    map: true,
    online: 'guide/larapinta',
    text: ['Next off-track', 'Points of interest'],
  },
  '22-map-walking': {
    map: true,
    text: ['Next off-track', 'Points of interest'],
  },
  '23-list-with-gps': { text: ['km ahead'] },
  '24-offline-map': { map: true, text: ['Offline maps ready', 'km off trail'] },
  '25-offline-maps-downloaded': { text: ['Offline maps ready', 'Delete'] },
  '26-map-dark': { map: true, online: 'guide/larapinta', text: ['Online', 'Points of interest'] },
  '27-back-from-background': {
    map: true,
    online: 'guide/larapinta',
    text: ['Online', 'Points of interest'],
  },
};

// The app's two error boundaries (MapErrorBoundary, app/_layout.tsx), title and
// body, and a map still loading. No screen may show any of these.
const LOADING = 'Loading map';
const BROKEN = [
  'Map unavailable',
  'The map encountered an error',
  'Something went wrong',
  'That screen could.{0,2}n.{0,2}t be shown',
  LOADING,
];
// src/api/error-message.ts: the request never got an answer.
const UNREACHABLE = 'Could.{0,2}n.{0,2}t reach the server';
// app/+not-found.tsx: a link that led nowhere.
const DEAD_END = 'This link does.{0,2}n.{0,2}t open anything';

// An empty body is 1 colour; the least of a real one, a single line of text, is 13.
const MIN_BODY_COLOURS = 8;
// Percent of a map's middle that is neither of its two commonest colours: 9-26
// when drawn, 1 or less while loading or with the trail but no tiles, under 4 for
// a message and a button.
const MIN_MAP_DETAIL = 7;

const GRID = 400;

/** Colours (4 bits a channel) in part of the grid, as fractions of the screen: count of each, commonest first. */
function colourCounts(grid, left, right, top, bottom) {
  const counts = new Map();
  for (let y = Math.round(top * GRID); y < bottom * GRID; y++) {
    for (let x = Math.round(left * GRID); x < right * GRID; x++) {
      const i = (y * GRID + x) * 3;
      const colour = ((grid[i] >> 4) << 8) | ((grid[i + 1] >> 4) << 4) | (grid[i + 2] >> 4);
      counts.set(colour, (counts.get(colour) ?? 0) + 1);
    }
  }
  return [...counts.values()].sort((a, b) => b - a);
}

/** `text` is what was read, ending `size=<w>x<h>`; `grid` is GRID x GRID RGB bytes of the whole screen. */
function measure(text, grid) {
  const size = /^size=(\d+)x(\d+)$/m.exec(text);
  if (!size || grid.length !== GRID * GRID * 3) throw new Error('not a screen-text reading');
  // Below the header, whose share of the height is larger on a phone, and above
  // the home indicator and an iPad's resize corner.
  const top = Number(size[2]) / Number(size[1]) > 1.7 ? 0.14 : 0.095;
  const body = colourCounts(grid, 0.02, 0.98, top, 0.95);
  // Clear of the cards over a map's top, the buttons on its right and the key.
  const middle = colourCounts(grid, 0.05, 0.8, 0.45, 0.8);
  const all = middle.reduce((sum, n) => sum + n, 0);
  return {
    colours: body.length,
    mapDetail: (100 * (all - middle[0] - (middle[1] ?? 0))) / all,
  };
}

/** What is wrong with a screenshot; empty when nothing is. */
function problems(screen, text, grid, also = []) {
  const rule = SCREENS[screen];
  if (!rule) throw new Error(`no rule for screen ${screen}`);
  const has = (phrase) => new RegExp(phrase, 'i').test(text);
  const found = [];
  for (const phrase of rule.deadEnd ? BROKEN : [...BROKEN, DEAD_END]) {
    if (has(phrase)) found.push(`shows [${phrase}]`);
  }
  for (const phrase of [...rule.text, ...also]) {
    if (!has(phrase)) found.push(`no [${phrase}]`);
  }
  const { colours, mapDetail } = measure(text, grid);
  if (colours < MIN_BODY_COLOURS) found.push(`nothing under the header (${colours} colours)`);
  if (rule.map && mapDetail < MIN_MAP_DETAIL) {
    found.push(`the map is not drawn (${mapDetail.toFixed(1)}% detail)`);
  }
  return found;
}

/**
 * The link to reopen if all that is wrong is an answer from the network that has
 * not come: a map without tiles or still loading, or the app saying it could not
 * reach the server. Anything else wrong as well makes it a fault. An empty
 * screen is one too: a spinner alone cannot be told from nothing.
 */
function stalledLink(screen, text, found) {
  const { online, map } = SCREENS[screen];
  if (!online || found.length === 0) return undefined;
  // Without its map or its answer, a screen may lack its texts
  const waiting =
    (map && found.includes(`shows [${LOADING}]`)) || new RegExp(UNREACHABLE, 'i').test(text);
  const excused = (problem) =>
    (map && problem.startsWith('the map is not drawn')) ||
    (waiting && (problem === `shows [${LOADING}]` || problem.startsWith('no [')));
  return found.every(excused) ? online : undefined;
}

module.exports = { GRID, SCREENS, BROKEN, DEAD_END, UNREACHABLE, measure, problems, stalledLink };

if (require.main === module) {
  const [screen, textFile, gridFile, ...also] = process.argv.slice(2);
  const text = fs.readFileSync(textFile, 'utf8');
  const found = problems(screen, text, fs.readFileSync(gridFile), also);
  console.log([found.join('; '), stalledLink(screen, text, found) ?? ''].join('\n'));
}
