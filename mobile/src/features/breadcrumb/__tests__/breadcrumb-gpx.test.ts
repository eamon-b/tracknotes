import { breadcrumbFileName, breadcrumbToGpx } from '../breadcrumb-gpx';
import { importGpx } from '@lib/gpx-import';
import { fxpXmlAdapter } from '@lib/xml-adapter-fxp';

describe('breadcrumbToGpx', () => {
  const gpx = breadcrumbToGpx({
    name: 'Off trail · Bibbulmun <Track> & co',
    description: 'Breadcrumb recorded with Tracknotes',
    points: [
      { lat: -35.1, lon: 149.2, ele: 612.34, time: Date.UTC(2026, 11, 13, 1, 2, 3) },
      { lat: -35.1001, lon: 149.2002, ele: null, time: Date.UTC(2026, 11, 13, 1, 3, 3) },
    ],
  });

  it('writes one track with every point, its elevation and time', () => {
    expect(gpx).toContain('<gpx version="1.1" creator="Tracknotes"');
    expect(gpx).toContain(
      '<trkpt lat="-35.1000000" lon="149.2000000"><ele>612.3</ele><time>2026-12-13T01:02:03.000Z</time></trkpt>',
    );
    expect(gpx).toContain(
      '<trkpt lat="-35.1001000" lon="149.2002000"><time>2026-12-13T01:03:03.000Z</time></trkpt>',
    );
    expect(gpx.match(/<trkpt /g)).toHaveLength(2);
  });

  it('escapes the name', () => {
    expect(gpx).toContain('<name>Off trail · Bibbulmun &lt;Track&gt; &amp; co</name>');
  });

  it('goes through the GPX import (Save as a guide) as a track', () => {
    const { trail } = importGpx(gpx, { adapter: fxpXmlAdapter });
    expect(trail.track.points.length).toBeGreaterThanOrEqual(2);
    expect(trail.track.totalDistance).toBeGreaterThan(0);
  });
});

describe('breadcrumbFileName', () => {
  it('slugs the name and adds the date', () => {
    expect(breadcrumbFileName('Australian Alps Walking Track', Date.UTC(2026, 11, 13, 5))).toBe(
      'breadcrumb-australian-alps-walking-track-2026-12-13.gpx',
    );
    expect(breadcrumbFileName('', NaN)).toBe('breadcrumb.gpx');
  });
});
