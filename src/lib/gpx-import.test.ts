/**
 * `importGpx` — the runtime ingestion entry point used by the web upload page
 * and the mobile document picker.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { hashString, importGpx, mintImportedWaypointIds } from './gpx-import';
import { fillMissingElevation } from './gpx-optimizer';
import { parseGpx } from './gpx-parser';
import { fxpXmlAdapter } from './xml-adapter-fxp';
import { calculateElevationBetween } from './track-geometry';
import { isResupplyWaypoint, isWaterWaypoint } from './waypoint-taxonomy';

const FIXTURES = resolve(__dirname, '../../tests/fixtures/gpx');
const fixture = (name: string): string => readFileSync(resolve(FIXTURES, `${name}.gpx`), 'utf-8');

/** A synthetic GPX with configurable elevation, for the report flags. */
function syntheticGpx(eles: number[]): string {
  const pts = eles
    .map((ele, i) => `<trkpt lat="${-33 + i * 0.001}" lon="${151 + i * 0.001}"><ele>${ele}</ele></trkpt>`)
    .join('');
  return `<?xml version="1.0"?><gpx xmlns="http://www.topografix.com/GPX/1/1">
    <metadata><name>Synthetic</name></metadata>
    <trk><name>Synth</name><trkseg>${pts}</trkseg></trk></gpx>`;
}

describe('importGpx', () => {
  it('builds a usable trail from a simple file', () => {
    const { trail, report } = importGpx(fixture('simple-trail'));

    expect(trail.track.points.length).toBe(19);
    expect(trail.waypoints.map(w => w.name)).toEqual(['Start', 'Campsite One', 'End']);
    expect(trail.config.name).toBe('Simple Test Trail');
    expect(trail.config.source).toBe('imported');
    expect(trail.config.direction).toEqual({ default: 'Start → End', reversed: 'End → Start' });
    expect(trail.config.lengthKm).toBeGreaterThan(0);
    expect(report.name).toBe('Simple Test Trail');
    expect(report.tracksFound).toBe(1);
    expect(report.tracksCombined).toBe(1);
    expect(report.waypointCount).toBe(3);
    expect(report.offTrailWaypointCount).toBe(0);
    expect(report.simplified).toBe(false);
  });

  it('mints u_ / uw_ ids that can never collide with registry ids', () => {
    const { trail, report } = importGpx(fixture('simple-trail'));

    expect(report.trailId).toMatch(/^u_[a-z0-9]+$/);
    expect(trail.config.id).toBe(report.trailId);
    for (const wp of trail.waypoints) {
      expect(wp.id).toMatch(/^uw_[a-z0-9]+$/);
    }
    expect(new Set(trail.waypoints.map(w => w.id)).size).toBe(trail.waypoints.length);
  });

  it('gives the same id to the same file every time', () => {
    const a = importGpx(fixture('simple-trail'));
    const b = importGpx(fixture('simple-trail'));
    expect(a.report.trailId).toBe(b.report.trailId);
    expect(a.trail.waypoints.map(w => w.id)).toEqual(b.trail.waypoints.map(w => w.id));

    const other = importGpx(fixture('waypoint-types'));
    expect(other.report.trailId).not.toBe(a.report.trailId);
  });

  it('honours an explicit name and id', () => {
    const { trail, report } = importGpx(fixture('simple-trail'), { name: 'My Walk', id: 'u_fixed' });
    expect(report.name).toBe('My Walk');
    expect(trail.config.name).toBe('My Walk');
    expect(trail.config.shortName).toBe('My Walk');
    expect(report.trailId).toBe('u_fixed');
  });

  it('falls back to the track name, then a generic name', () => {
    const noMetadata =
      '<gpx><trk><name>Track Name Only</name><trkseg>' +
      '<trkpt lat="-33" lon="151"/><trkpt lat="-33.01" lon="151.01"/></trkseg></trk></gpx>';
    expect(importGpx(noMetadata).report.name).toBe('Track Name Only');

    const anonymous =
      '<gpx><trk><trkseg>' + '<trkpt lat="-33" lon="151"/><trkpt lat="-33.01" lon="151.01"/></trkseg></trk></gpx>';
    expect(importGpx(anonymous).report.name).toBe('Imported trail');
  });

  it('flags a file with no elevation data', () => {
    const { trail, report } = importGpx(fixture('no-elevation'));
    expect(report.hasElevation).toBe(false);
    expect(report.elevationLooksNoisy).toBe(false);
    expect(trail.track.totalAscent).toBe(0);
    expect(report.warnings.some(w => /No elevation data/.test(w))).toBe(true);
  });

  it('places a waypoint beside a long straight leg on the route', () => {
    const wpt = '<wpt lat="-37.0002" lon="147.05"><name>Halfway Campsite</name></wpt>';
    const line = [147, 147.1].map(lon => `<trkpt lat="-37" lon="${lon}"><ele>100</ele></trkpt>`).join('');
    const plain = importGpx(`<gpx><trk><trkseg>${line}</trkseg></trk></gpx>`);
    const { trail, report } = importGpx(`<gpx>${wpt}<trk><trkseg>${line}</trkseg></trk></gpx>`);
    expect(report.offTrailWaypointCount).toBe(0);
    expect(trail.waypoints[0].totalDistance).toBeCloseTo(plain.trail.track.totalDistance / 2, 1);
    expect(trail.track.totalDistance).toBeCloseTo(plain.trail.track.totalDistance, 3);
    expect(report.sourcePointCount).toBe(2);
  });

  it('does not place a waypoint on the jump between two segments, and reports the jump', () => {
    const seg = (from: number) =>
      `<trkseg><trkpt lat="-37" lon="${from}"/><trkpt lat="-37" lon="${from + 0.01}"/></trkseg>`;
    const wpt = '<wpt lat="-37" lon="147.25"><name>Far shore</name></wpt>';
    const { report } = importGpx(`<gpx>${wpt}<trk><name>W</name>${seg(147)}${seg(147.5)}</trk></gpx>`);
    expect(report.offTrailWaypointCount).toBe(1);
    expect(
      report.warnings.some(w => /^"W" stops and starts again somewhere else once \(43\d\d\dm apart\)/.test(w))
    ).toBe(true);
    // A recorder pausing is not a gap.
    const paused = importGpx(`<gpx><trk><name>W</name>${seg(147)}${seg(147.0105)}</trk></gpx>`);
    expect(paused.report.warnings.some(w => w.includes('stops and starts'))).toBe(false);
  });

  it('uses the route when the only track is empty', () => {
    const { trail } = importGpx(
      '<gpx><trk><name>Empty</name></trk><rte><name>R</name>' +
        '<rtept lat="-37" lon="147"/><rtept lat="-37" lon="147.1"/></rte></gpx>'
    );
    expect(trail.track.totalDistance).toBeGreaterThan(8);
  });

  it('counts an alternate the way it counts the main route', () => {
    // One noisy recording, walked as the main line and again 90 m to the east.
    let seed = 3;
    let main = '';
    let beside = '';
    for (let i = 0; i < 600; i++) {
      seed = (seed * 16807) % 2147483647;
      const ele = 500 + Math.sin(i / 60) * 40 + (seed / 2147483647 - 0.5) * 6;
      main += `<trkpt lat="${-37 + i * 0.0001}" lon="147"><ele>${ele}</ele></trkpt>`;
      beside += `<trkpt lat="${-37 + i * 0.0001}" lon="147.001"><ele>${ele}</ele></trkpt>`;
    }
    const wpt = '<wpt lat="-36.97" lon="147.001"><name>Camp</name></wpt>';
    const { trail } = importGpx(
      `<gpx>${wpt}<trk><name>Main</name><trkseg>${main}</trkseg></trk>` +
        `<trk><name>Alt: beside</name><trkseg>${beside}</trkseg></trk></gpx>`
    );
    const [alternate] = trail.alternates;
    expect(trail.track.totalAscent).toBeGreaterThan(50);
    expect(alternate.elevation).toEqual({
      ascent: Math.round(trail.track.totalAscent),
      descent: Math.round(trail.track.totalDescent),
    });
    expect(alternate.waypoints![0].totalAscent).toBe(trail.waypoints[0].totalAscent);
  });

  it('fills the height of points that have none, instead of dropping them to sea level', () => {
    // A level walk at 1,000 m with a hand-drawn stretch, a void and an open end.
    const heights = Array.from({ length: 200 }, (_, i) => {
      if (i >= 60 && i < 90) return '';
      if (i >= 120 && i < 125) return '<ele>-32768</ele>';
      return i >= 195 ? '' : '<ele>1000</ele>';
    });
    const points = heights.map((ele, i) => `<trkpt lat="${-37 + i * 0.0005}" lon="147">${ele}</trkpt>`).join('');
    const { trail, report } = importGpx(`<gpx><trk><name>W</name><trkseg>${points}</trkseg></trk></gpx>`);
    expect(trail.track.totalAscent).toBe(0);
    expect(trail.track.points.every(p => p.ele === 1000)).toBe(true);
    expect(report.elevationLooksNoisy).toBe(false);
    expect(report.warnings).toEqual([
      '40 of 200 points have no elevation: their height was filled in from the points either side.',
    ]);
  });

  it('keeps a real 0 m, and climbs evenly across a stretch with no heights', () => {
    const heights = [0, 0, 0, null, null, null, 40, 40];
    const points = heights
      .map((e, i) => `<trkpt lat="${-37 + i * 0.001}" lon="147">${e === null ? '' : `<ele>${e}</ele>`}</trkpt>`)
      .join('');
    const xml = `<gpx><trk><name>W</name><trkseg>${points}</trkseg></trk></gpx>`;
    const filled = fillMissingElevation(parseGpx(xml).tracks[0].segments[0].points).map(p => Math.round(p.ele));
    expect(filled).toEqual([0, 0, 0, 10, 20, 30, 40, 40]);
  });

  it('does not flag clean elevation as noisy', () => {
    // A smooth 0 → 1000m climb.
    const eles = Array.from({ length: 200 }, (_, i) => i * 5);
    const { report } = importGpx(syntheticGpx(eles));
    expect(report.hasElevation).toBe(true);
    expect(report.elevationLooksNoisy).toBe(false);
  });

  it('flags barometric noise and keeps the ascent total sane', () => {
    // A gentle climb buried under ±40m sample-to-sample jitter.
    const eles = Array.from({ length: 400 }, (_, i) => i * 0.5 + (i % 2 === 0 ? 40 : -40));
    const { trail, report } = importGpx(syntheticGpx(eles));

    expect(report.hasElevation).toBe(true);
    expect(report.elevationLooksNoisy).toBe(true);
    expect(report.warnings.some(w => /noisy/.test(w))).toBe(true);

    const rawAscent = importGpx(syntheticGpx(eles), { cleanElevation: false }).trail.track.totalAscent;
    expect(rawAscent).toBeGreaterThan(10000);
    expect(trail.track.totalAscent).toBeLessThan(rawAscent / 5);
  });

  it('writes the thresholded climb onto the points, so a km range climbs what the header says', () => {
    // Slow swings under the 3 m band, which smoothing keeps and the band drops
    // but a raw step sum would count.
    const eles = Array.from({ length: 400 }, (_, i) => 500 + 1.4 * Math.sin((2 * Math.PI * i) / 20));
    const { trail } = importGpx(syntheticGpx(eles), { targetPoints: 0 });
    const points = trail.track.points;
    expect(points.every(p => typeof p.cumAscent === 'number' && typeof p.cumDescent === 'number')).toBe(true);
    const whole = calculateElevationBetween(0, trail.track.totalDistance, points);
    expect(whole.gain).toBe(Math.round(trail.track.totalAscent));
    expect(whole.loss).toBe(Math.round(trail.track.totalDescent));
    // The raw steps would have made it several times that.
    const raw = calculateElevationBetween(
      0,
      trail.track.totalDistance,
      points.map(({ cumAscent: _a, cumDescent: _d, ...p }) => p)
    );
    expect(raw.gain).toBeGreaterThan(whole.gain + 20);
  });

  it('keeps the climb of a dense, smooth track instead of filtering every step out', () => {
    // 1,500 m up in 0.5 m steps, the shape of a smoothed DEM export. Against a
    // per-step 3 m filter this read 0 m and was called "noisy".
    const eles = Array.from({ length: 3001 }, (_, i) => 100 + i * 0.5);
    const wpts = [500, 1500, 2500]
      .map(i => `<wpt lat="${-33 + i * 0.001}" lon="${151 + i * 0.001}"><name>WP ${i}</name></wpt>`)
      .join('');
    const xml = syntheticGpx(eles).replace('<trk>', `${wpts}<trk>`);
    const { trail, report } = importGpx(xml, { targetPoints: 0 });

    expect(report.elevationLooksNoisy).toBe(false);
    expect(trail.track.totalAscent).toBeGreaterThanOrEqual(1490);
    expect(trail.track.totalAscent).toBeLessThanOrEqual(1500);

    // The waypoints' climb is measured the same way as the total, so their
    // running figure never claims more than the trail has.
    const ascents = trail.waypoints.map(w => w.totalAscent);
    expect(ascents).toHaveLength(3);
    expect(ascents[0]).toBeCloseTo(250, -1);
    expect(ascents[2]).toBeCloseTo(1250, -1);
    expect(ascents[2]).toBeLessThanOrEqual(Math.round(trail.track.totalAscent));
    expect(trail.waypoints.reduce((sum, w) => sum + w.ascent, 0)).toBe(ascents[2]);
  });

  it('ignores wiggles inside the 3 m band in the waypoints as well as the total', () => {
    const eles = Array.from({ length: 400 }, (_, i) => 100 + (i % 2) * 1.5);
    const xml = syntheticGpx(eles).replace(
      '<trk>',
      `<wpt lat="${-33 + 300 * 0.001}" lon="${151 + 300 * 0.001}"><name>Hut</name></wpt><trk>`
    );
    const { trail } = importGpx(xml, { targetPoints: 0 });
    expect(trail.track.totalAscent).toBe(0);
    expect(trail.waypoints[0].totalAscent).toBe(0);
  });

  describe('a file of one track per day', () => {
    // Day 1 runs A → B (5.5 km), Day 2 B → C (16.7 km), due north.
    const leg = (name: string, fromLat: number, toLat: number) => {
      const steps = Math.round((toLat - fromLat) / 0.001);
      const pts = Array.from(
        { length: steps + 1 },
        (_, i) => `<trkpt lat="${(fromLat + i * 0.001).toFixed(3)}" lon="151"><ele>10</ele></trkpt>`
      ).join('');
      return `<trk><name>${name}</name><trkseg>${pts}</trkseg></trk>`;
    };
    const A = -33.15;
    const B = -33.1;
    const C = -32.95;
    const gpx = (...tracks: string[]) =>
      `<?xml version="1.0"?><gpx xmlns="http://www.topografix.com/GPX/1/1">${tracks.join('')}</gpx>`;

    it('starts from the first day, not from the longest one', () => {
      const { trail, report } = importGpx(gpx(leg('Day 1', A, B), leg('Day 2', B, C)));
      expect(report.tracksCombined).toBe(2);
      // km 0 is the start of Day 1. Starting from the longer Day 2 built the
      // route C → B → A, the whole walk backwards.
      expect(trail.track.points[0].lat).toBeCloseTo(A, 6);
      expect(trail.track.points[trail.track.points.length - 1].lat).toBeCloseTo(C, 6);
    });

    it('never turns the first track round, even when the days are listed out of order', () => {
      const { trail } = importGpx(gpx(leg('Day 2', B, C), leg('Day 1', A, B)));
      expect(trail.track.points[0].lat).toBeCloseTo(A, 6);
      expect(trail.track.points[trail.track.points.length - 1].lat).toBeCloseTo(C, 6);
    });

    it('still builds a single-track file exactly as drawn', () => {
      const { trail } = importGpx(gpx(leg('Only', A, C)));
      expect(trail.track.points[0].lat).toBeCloseTo(A, 6);
    });
  });

  it('reports gaps when several tracks are chained into one route', () => {
    const far = `<?xml version="1.0"?><gpx xmlns="http://www.topografix.com/GPX/1/1">
      <trk><name>Leg 1</name><trkseg>
        <trkpt lat="-33.0" lon="151.0"><ele>10</ele></trkpt>
        <trkpt lat="-33.01" lon="151.0"><ele>12</ele></trkpt>
      </trkseg></trk>
      <trk><name>Leg 2</name><trkseg>
        <trkpt lat="-33.2" lon="151.0"><ele>14</ele></trkpt>
        <trkpt lat="-33.21" lon="151.0"><ele>16</ele></trkpt>
      </trkseg></trk>
    </gpx>`;
    const { report } = importGpx(far);

    expect(report.tracksFound).toBe(2);
    expect(report.tracksCombined).toBe(2);
    expect(report.gapWarnings.length).toBeGreaterThan(0);
    expect(report.warnings.some(w => /gap between/.test(w))).toBe(true);
  });

  it('words a self-retrace for someone who can only edit their GPX', () => {
    // 20 km north, then 5 km out-and-back along the same line: a terminal spur.
    const pt = (i: number) => `<trkpt lat="${-33 + i * 0.001}" lon="151"><ele>10</ele></trkpt>`;
    const north = Array.from({ length: 200 }, (_, i) => pt(i));
    const spur = Array.from({ length: 45 }, (_, i) => pt(200 + i));
    const back = Array.from({ length: 45 }, (_, i) => pt(244 - i));
    const xml = `<?xml version="1.0"?><gpx xmlns="http://www.topografix.com/GPX/1/1">
      <trk><name>Walk</name><trkseg>${[...north, ...spur, ...back].join('')}</trkseg></trk></gpx>`;
    const { report } = importGpx(xml);

    const retrace = report.warnings.find(w => /doubles back/.test(w));
    expect(retrace).toBeDefined();
    expect(retrace).toMatch(/at the end of the route/);
    expect(retrace).toMatch(/own <trk> named "Side trip: …"/);
    // Never the build script's advice — an importer has no trail.json.
    expect(report.warnings.some(w => /trail\.json|extractSpurs/.test(w))).toBe(false);
  });

  it('handles an <rte>-only file', () => {
    const { trail, report } = importGpx(fixture('route-only'));
    expect(trail.track.points).toHaveLength(4);
    expect(report.name).toBe('Route Only Trail');
    expect(report.tracksFound).toBe(1);
  });

  it('respects an explicit <wpt><type>', () => {
    const { trail } = importGpx(fixture('waypoint-types'));
    const lookout = trail.waypoints.find(w => w.name === 'Bay Lookout');
    expect(lookout?.type).toBe('mountain');
    expect(trail.waypoints.find(w => w.name === 'Cliff Camp')?.type).toBe('campsite');
  });

  it('simplifies to the point budget and reports it', () => {
    const eles = Array.from({ length: 800 }, (_, i) => 100 + Math.sin(i / 7) * 30);
    const { trail, report } = importGpx(syntheticGpx(eles), { targetPoints: 200 });

    expect(report.simplified).toBe(true);
    expect(report.sourcePointCount).toBe(800);
    expect(trail.track.points.length).toBeLessThan(300);
    expect(report.pointCount).toBe(trail.track.points.length);
    // Track indices still address the built track after simplification.
    for (const wp of trail.waypoints) expect(trail.track.points[wp.trackIndex]).toBeDefined();
  });

  it('measures a thinned track on every point of the file', () => {
    // 6,000 points of a weaving, rolling line, with a camp every 500 points.
    let points = '';
    let alternate = '';
    let camps = '';
    for (let i = 0; i < 6000; i++) {
      const lat = -37 + i * 0.0001;
      const lon = 147 + Math.sin(i / 4) * 0.0002;
      points += `<trkpt lat="${lat}" lon="${lon}"><ele>${500 + Math.sin(i / 40) * 60}</ele></trkpt>`;
      alternate += `<trkpt lat="${lat}" lon="${lon + 0.002}"><ele>${500 + Math.sin(i / 40) * 60}</ele></trkpt>`;
      if (i % 500 === 250) camps += `<wpt lat="${lat}" lon="${lon}"><name>Camp ${i}</name></wpt>`;
    }
    const xml =
      `<gpx version="1.1">${camps}<trk><name>Walk</name><trkseg>${points}</trkseg></trk>` +
      `<trk><name>Alt: beside it</name><trkseg>${alternate}</trkseg></trk></gpx>`;
    const full = importGpx(xml, { targetPoints: 0 }).trail;
    const { trail, report } = importGpx(xml, { targetPoints: 1000 });

    expect(report.simplified).toBe(true);
    expect(report.pointCount).toBe(trail.track.points.length);
    expect(trail.track.points.length).toBeLessThan(1200);
    expect(trail.track.totalDistance).toBe(full.track.totalDistance);
    expect(trail.track.totalAscent).toBe(full.track.totalAscent);
    const last = trail.track.points[trail.track.points.length - 1];
    expect(last.dist).toBe(full.track.totalDistance);
    expect(last.cumAscent).toBe(Math.round(full.track.totalAscent));

    // Every waypoint keeps its km and its own point.
    expect(trail.waypoints).toHaveLength(12);
    expect(trail.waypoints.map(w => ({ ...w, trackIndex: 0 }))).toEqual(
      full.waypoints.map(w => ({ ...w, trackIndex: 0 }))
    );
    trail.waypoints.forEach((w, i) => {
      expect(trail.track.points[w.trackIndex]).toEqual(full.track.points[full.waypoints[i].trackIndex]);
    });

    const [alt] = trail.alternates;
    const [fullAlt] = full.alternates;
    expect(alt.points.length).toBeLessThan(1200);
    expect([alt.distance, alt.startDistance, alt.endDistance]).toEqual([
      fullAlt.distance,
      fullAlt.startDistance,
      fullAlt.endDistance,
    ]);
    expect(trail.track.points[alt.startTrackIndex!]).toEqual(full.track.points[fullAlt.startTrackIndex!]);
    alt.waypoints!.forEach((w, i) => {
      expect(alt.points[w.variantTrackIndex]).toEqual(fullAlt.points[fullAlt.waypoints![i].variantTrackIndex]);
    });
    // The drawn line is still a subset of the track's own points.
    const own = new Set(trail.track.points);
    expect(trail.track.displayPoints.every(p => own.has(p))).toBe(true);
  });

  it('keeps full resolution when targetPoints is 0', () => {
    const eles = Array.from({ length: 300 }, () => 100);
    const { trail, report } = importGpx(syntheticGpx(eles), { targetPoints: 0 });
    expect(report.simplified).toBe(false);
    expect(trail.track.points).toHaveLength(300);
  });

  it('rejects a file with no track or route points', () => {
    expect(() => importGpx(fixture('empty-track'))).toThrow(/no track or route points/);
  });

  it('rejects a bad coordinate', () => {
    expect(() => importGpx(fixture('bad-coordinates'))).toThrow(/Invalid lat/);
  });

  it('honours the parser caps', () => {
    expect(() => importGpx(fixture('simple-trail'), { limits: { maxPointCount: 2 } })).toThrow(/too many points/);
  });

  it('produces the same trail through the fast-xml-parser adapter', () => {
    const viaDom = importGpx(fixture('simple-trail'));
    const viaFxp = importGpx(fixture('simple-trail'), { adapter: fxpXmlAdapter });
    expect(viaFxp.trail).toEqual(viaDom.trail);
    expect(viaFxp.report).toEqual(viaDom.report);
  });
});

describe('hashString', () => {
  it('is stable, short and base36', () => {
    expect(hashString('hello')).toBe(hashString('hello'));
    expect(hashString('hello')).toMatch(/^[a-z0-9]{12}$/);
  });

  it('separates similar inputs', () => {
    const ids = new Set(['a', 'b', 'ab', 'ba', ''].map(hashString));
    expect(ids.size).toBe(5);
  });

  it('needs no crypto or Node globals', () => {
    expect(typeof hashString('x')).toBe('string');
  });
});

describe('mintImportedWaypointIds', () => {
  it('namespaces ids under uw_ and keeps them unique per position', () => {
    const config = {
      id: 'u_abc',
      name: 'T',
      shortName: 'T',
      region: 'Imported',
      lengthKm: 0,
      gpxFile: '',
    };
    const ids = mintImportedWaypointIds(
      [
        { name: 'Same', lat: 1, lon: 2, type: 'waypoint' },
        { name: 'Same', lat: 1, lon: 2, type: 'waypoint' },
      ],
      config
    );
    expect(ids[0]).toMatch(/^uw_/);
    expect(ids[0]).not.toBe(ids[1]);
    expect(mintImportedWaypointIds([{ name: 'Same', lat: 1, lon: 2, type: 'waypoint' }], config)[0]).toBe(ids[0]);
  });

  describe('waypoint type inference from names', () => {
    // A user's GPX has no CalTopo folders and no `C:`/`WT:` prefixes, so without
    // keyword inference every waypoint would land on 'waypoint' and the plan
    // calculators would find no water and no resupply at all.
    it('types keyword-named waypoints', () => {
      const { trail } = importGpx(fixture('keyword-waypoints'));
      const types = new Map(trail.waypoints.map(w => [w.name, w.type]));

      expect(types.get('Northcliffe trailhead')).toBe('trailhead');
      expect(types.get('Wallaby Creek Campsite')).toBe('campsite');
      expect(types.get('Water tank (rainwater)')).toBe('water-tank');
      expect(types.get('Coles Supermarket')).toBe('food');
      expect(types.get('Hut 3')).toBe('hut');
    });

    it('leaves a name no rule matches unclassified rather than guessing', () => {
      const { trail } = importGpx(fixture('keyword-waypoints'));
      expect(trail.waypoints.find(w => w.name === 'Heavitree Gap')?.type).toBe('waypoint');
    });

    it('does not rename the waypoints it types', () => {
      const { trail } = importGpx(fixture('keyword-waypoints'));
      expect(trail.waypoints.map(w => w.name)).toEqual([
        'Northcliffe trailhead',
        'Wallaby Creek Campsite',
        'Water tank (rainwater)',
        'Coles Supermarket',
        'Hut 3',
        'Heavitree Gap',
        'Bay Lookout',
      ]);
    });

    it('reports how many were inferred and how many are still unclassified', () => {
      const { report } = importGpx(fixture('keyword-waypoints'));
      expect(report.keywordTypedWaypointCount).toBe(5);
      expect(report.unclassifiedWaypointCount).toBe(1);
    });

    it('reports zero inferred when nothing needs inferring', () => {
      // Both waypoints in this fixture are typed by an explicit <type> or a
      // `C:` prefix, so the keyword tier has nothing to do.
      const { report } = importGpx(fixture('waypoint-types'));
      expect(report.keywordTypedWaypointCount).toBe(0);
      expect(report.unclassifiedWaypointCount).toBe(0);
    });

    it('feeds the water and resupply plan families', () => {
      // The point of the whole tier: an imported trail now has a water source
      // and a resupply point for the plan calculators to work with.
      const { trail } = importGpx(fixture('keyword-waypoints'));
      expect(trail.waypoints.filter(w => isWaterWaypoint(w.type))).toHaveLength(1);
      expect(trail.waypoints.filter(w => isResupplyWaypoint(w.type))).toHaveLength(1);
    });
  });
});
