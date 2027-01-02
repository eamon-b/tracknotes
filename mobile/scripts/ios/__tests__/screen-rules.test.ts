/**
 * The simulator check's rules must fail on a broken screen: a green run is the
 * only evidence that the iOS app draws anything.
 */
import fs from 'fs';
import path from 'path';

const { GRID, SCREENS, BROKEN, DEAD_END, problems } = require('../screen-rules.js');

const SIZE = { iphone: 'size=1206x2622', ipad: 'size=1640x2360' };
const names = Object.keys(SCREENS);
const maps = names.filter((name) => SCREENS[name].map);

/** A screen: a header, and under it `colour(x, y)` (fractions of the screen). */
function screen(colour: (x: number, y: number) => number[]): Uint8Array {
  const grid = new Uint8Array(GRID * GRID * 3);
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const rgb = y < GRID * 0.08 ? [27, 67, 50] : colour(x / GRID, y / GRID);
      grid.set(rgb, (y * GRID + x) * 3);
    }
  }
  return grid;
}
const white = [255, 255, 255];
const grey = (n: number) => [n, n, n];
const blank = screen(() => white);
/** Hills: many colours, none of them most of the picture. */
const drawn = screen((x, y) => grey(Math.floor((x * 7 + y * 13) * 40) % 256));
/** A message in the middle of a white screen, every shade of smoothed type. */
const message = screen((x, y) =>
  Math.abs(y - 0.6) < 0.01 ? grey(Math.floor(x * 1600) % 256) : white,
);

/** Plain text that a rule's pattern matches. */
const sample = (pattern: string) => pattern.replace('\\d', '9').replace(/\.\{0,2\}/g, '');
const body = (name: string) => SCREENS[name].text.map(sample).join('\n');
const read = (text: string, size = SIZE.iphone) => `${text}\n${size}\n`;
const CHROME =
  '9:41\n< Resupply\nLarapinta\nMap\nElevation\nList\nDirection\nWestbound\nShow my location';

describe.each(names)('%s', (name) => {
  it.each(Object.entries(SIZE))('passes when drawn (%s)', (_device, size) => {
    expect(problems(name, read(`${CHROME}\n${body(name)}`, size), drawn)).toEqual([]);
  });

  it('fails on a header over nothing, by its text and by its colours', () => {
    const found = problems(name, read(CHROME), blank).join();
    expect(found).toContain('no [');
    expect(found).toContain('nothing under the header (1 colours)');
  });

  it.each(BROKEN as string[])('fails when it also shows "%s"', (phrase) => {
    const text = read(`${CHROME}\n${body(name)}\n${sample(phrase)}`);
    expect(problems(name, text, drawn)).toEqual([`shows [${phrase}]`]);
  });
});

it.each(maps)('%s fails when its text is there but the map is not', (name) => {
  expect(problems(name, read(`${CHROME}\n${body(name)}`), message).join()).toContain(
    'the map is not drawn',
  );
});

it('asks for the texts smoke.sh adds', () => {
  const text = read(`${CHROME}\n${body('11-waypoint')}`);
  expect(problems('11-waypoint', text, drawn, ['Wallaby Gap'])).toEqual(['no [Wallaby Gap]']);
});

it('has a rule for every check in smoke.sh, and no more', () => {
  const script = fs.readFileSync(path.join(__dirname, '../smoke.sh'), 'utf8');
  const checked = [...script.matchAll(/\bcheck (\d\d\w?-[\w-]+)/g)].map((match) => match[1]);
  expect(checked.sort()).toEqual([...names].sort());
});

// Reworded in the app, these would stop matching and the check would go quiet.
it.each([
  [DEAD_END, 'app/+not-found.tsx'],
  [BROKEN[0], 'src/features/map/MapErrorBoundary.tsx'],
  [BROKEN[1], 'src/features/map/MapErrorBoundary.tsx'],
  [BROKEN[2], 'app/_layout.tsx'],
  [BROKEN[3], 'app/_layout.tsx'],
  [BROKEN[4], 'src/features/map/GuideMap.tsx'],
])('"%s" is what %s says', (phrase, file) => {
  expect(fs.readFileSync(path.join(__dirname, '../../..', file), 'utf8')).toMatch(
    new RegExp(phrase),
  );
});
