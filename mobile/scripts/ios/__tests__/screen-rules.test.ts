/**
 * The simulator check's rules must fail on a broken screen: a green run is the
 * only evidence that the iOS app draws anything.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

const {
  GRID,
  SCREENS,
  BROKEN,
  DEAD_END,
  UNREACHABLE,
  problems,
  stalledLink,
} = require('../screen-rules.js');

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
  [UNREACHABLE, 'src/api/error-message.ts'],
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

const MAP = '02-guide-map-cold-link';
const PLAN = '17-shared-plan-missing';
const unreachable = "Couldn't reach the server — check your\nconnection and try again.\nTRY AGAIN";

describe('which screens are only waiting for the network', () => {
  const link = (name: string, text: string, grid: Uint8Array) =>
    stalledLink(name, read(text), problems(name, read(text), grid));

  it('only screens whose test a fresh opening repeats', () => {
    // 27's retry leaves the app and comes back again (check.sh)
    expect(names.filter((name) => SCREENS[name].online)).toEqual([
      MAP,
      PLAN,
      '21-map-with-gps',
      '26-map-dark',
      '27-back-from-background',
    ]);
  });
  it.each(maps.filter((name) => SCREENS[name].online))('%s without tiles', (name) => {
    expect(link(name, body(name), message)).toBe('guide/larapinta');
    expect(link(name, 'Loading map…', message)).toBe('guide/larapinta');
  });
  it('the shared plan without an answer', () => {
    expect(link(PLAN, unreachable, drawn)).toBe('plan/no-such-plan');
  });
  it.each(names)('not %s when it is right, empty, or shows an error', (name) => {
    expect(link(name, body(name), drawn)).toBeUndefined();
    expect(link(name, CHROME, blank)).toBeUndefined();
    for (const phrase of [...BROKEN.filter((p: string) => p !== 'Loading map'), DEAD_END]) {
      if (phrase === DEAD_END && SCREENS[name].deadEnd) continue;
      for (const stall of [body(name), 'Loading map…', unreachable]) {
        expect(link(name, `${stall}\n${sample(phrase)}`, message)).toBeUndefined();
      }
    }
  });
  it.each([
    ['the offline map, whose tiles are on the device', '24-offline-map'],
    ['the map that was open before the walk', '22-map-walking'],
  ])('not %s', (_what, name) => {
    expect(link(name, body(name), message)).toBeUndefined();
    expect(link(name, 'Loading map…', message)).toBeUndefined();
  });
  it('not a map that lacks its texts as well as its tiles', () => {
    expect(link(MAP, 'Online', message)).toBeUndefined();
  });
});

/** The real check.sh and screen-rules.js, with a stand-in simulator. */
describe('check.sh', () => {
  type Opening = { text: string; grid: Uint8Array; pid?: string };
  const good = { text: body(MAP), grid: drawn };
  const noTiles = { text: body(MAP), grid: message };
  const crashedMap = { text: `${body(MAP)}\nMap unavailable`, grid: message };
  let dir: string;
  beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-sh-'))));
  afterEach(() => fs.rmSync(dir, { recursive: true }));

  /** Runs `script`; each time the app is opened it shows the next of `openings`, the last for good. */
  function run(openings: Opening[], script: string) {
    fs.mkdirSync(path.join(dir, 'screens'));
    openings.forEach(({ text, grid, pid = '100' }, i) => {
      fs.writeFileSync(path.join(dir, `text${i}`), read(text));
      fs.writeFileSync(path.join(dir, `grid${i}`), grid);
      fs.writeFileSync(path.join(dir, `pid${i}`), pid);
    });
    fs.writeFileSync(
      path.join(dir, 'screen-text'),
      '#!/usr/bin/env bash\nd=$(dirname "$0"); n=$(cat "$d/n"); cp "$d/grid$n" "$2"; cat "$d/text$n"\n',
      { mode: 0o755 },
    );
    fs.writeFileSync(path.join(dir, 'n'), '0');
    const result = spawnSync(
      'bash',
      [
        '-c',
        `set -euo pipefail
        ID=app HERE=$1 OUT=$2 WORK=$2
        . "$HERE/check.sh"
        sleep() { :; }
        sim() {
          case $1 in
            io) : > "$3" ;;
            openurl) echo "$2" >> "$OUT/opened"
              n=$(($(cat "$OUT/n") + 1)); [ $n -ge ${openings.length} ] || echo $n > "$OUT/n" ;;
          esac
        }
        app_pid() { cat "$OUT/pid$(cat "$OUT/n")"; }
        leave_and_return() { echo left >> "$OUT/opened"; }
        ${script}
        exit $FAILED`,
        'check',
        path.join(__dirname, '..'),
        dir,
      ],
      { encoding: 'utf8' },
    );
    const lines = (file: string) => {
      const at = path.join(dir, file);
      return fs.existsSync(at) ? fs.readFileSync(at, 'utf8').trim().split('\n') : [];
    };
    expect(result.stderr).toBe('');
    return { failed: result.status !== 0, summary: lines('summary.md'), opened: lines('opened') };
  }

  it('passes a good screen without reopening it', () => {
    const { failed, summary, opened } = run([good], `check ${MAP}`);
    expect([failed, summary, opened]).toEqual([false, [`- ok ${MAP}`], []]);
  });

  it('reopens a map without tiles, and says so', () => {
    const { failed, summary, opened } = run([noTiles, noTiles, good], `check ${MAP}`);
    expect(failed).toBe(false);
    expect(summary).toEqual([
      expect.stringMatching(/^- RETRY 02-.*the map is not drawn.*\(1 of 2\)$/),
      expect.stringMatching(/^- RETRY 02-.*\(2 of 2\)$/),
      `- ok ${MAP}`,
    ]);
    expect(opened).toEqual(Array(2).fill('tracknotes://guide/larapinta'));
    expect(fs.existsSync(path.join(dir, `screens/${MAP}-stalled-2.png`))).toBe(true);
  });

  it('reopens the shared plan when the server was not reached', () => {
    const answers = [
      { text: unreachable, grid: drawn },
      { text: body(PLAN), grid: drawn },
    ];
    const { failed, opened } = run(answers, `check ${PLAN}`);
    expect([failed, opened]).toEqual([false, ['tracknotes://plan/no-such-plan']]);
  });

  it('fails a map that never draws, after two reopenings', () => {
    const { failed, summary, opened } = run([noTiles], `check ${MAP}`);
    expect(failed).toBe(true);
    expect(opened).toHaveLength(2);
    expect(summary).toHaveLength(3);
    expect(summary[2]).toMatch(/^- FAIL 02-.*the map is not drawn/);
  });

  it.each([
    ['a crashed map', [crashedMap, good], '', 'Map unavailable'],
    ['an app that died', [{ ...noTiles, pid: '' }, good], '', 'not running'],
    ['an app that restarted', [noTiles, good], 'LAST_PID=99; ', 'restarted (99 to 100)'],
    ['a fault on reopening', [noTiles, crashedMap, good], '', 'Map unavailable'],
    ['a death on reopening', [noTiles, { ...noTiles, pid: '' }, good], '', 'not running'],
  ])('does not reopen after %s', (_what, openings, before, reason) => {
    const { failed, summary, opened } = run(openings, `${before}check ${MAP}`);
    expect(failed).toBe(true);
    expect(opened).toHaveLength(openings.length - 2);
    expect(summary[summary.length - 1]).toContain(reason);
  });

  it('leaves the app again when it reopens the screen that tests coming back', () => {
    const { failed, opened } = run([noTiles, good], 'check 27-back-from-background');
    expect([failed, opened]).toEqual([false, ['tracknotes://guide/larapinta', 'left']]);
  });

  it('fails a map that goes blank on the walk, though a fresh one would draw', () => {
    const gps = { text: body('21-map-with-gps'), grid: drawn };
    const { failed, summary, opened } = run(
      [gps, { ...gps, grid: message }, gps],
      'check 21-map-with-gps; echo 1 > "$OUT/n"; check 22-map-walking',
    );
    expect([failed, opened]).toEqual([true, []]);
    expect(summary[1]).toMatch(/^- FAIL 22-.*the map is not drawn/);
  });

  it.each([
    ['while away', '100', 'restarted (100 to 200)'],
    ['before leaving', '', 'restarted (none to 200)'],
  ])('fails 27 when the reopened app dies %s', (_when, pid, reason) => {
    const { failed, summary } = run(
      [noTiles, { ...good, pid }],
      'leave_and_return() { echo 200 > "$OUT/pid1"; }; check 27-back-from-background',
    );
    expect(failed).toBe(true);
    expect(summary[1]).toContain(reason);
  });

  it('stops reopening when the run has used up its share', () => {
    const { failed, summary, opened } = run(
      [noTiles],
      `REOPENED=$((MAX_REOPENED - 1)); check ${MAP}; check 26-map-dark`,
    );
    expect([failed, opened.length, summary.length]).toEqual([true, 1, 3]);
  });
});
