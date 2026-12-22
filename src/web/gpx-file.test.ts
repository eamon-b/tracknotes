import { describe, it, expect } from 'vitest';
import { decodeGpxBytes, explainImportError } from './gpx-file';

const latin1 = (s: string): ArrayBuffer => Uint8Array.from(s, ch => ch.charCodeAt(0)).buffer;
const utf8 = (s: string): ArrayBuffer => new TextEncoder().encode(s).buffer as ArrayBuffer;

describe('decodeGpxBytes', () => {
  it('reads the declared encoding when the bytes are not UTF-8', () => {
    const xml = '<?xml version="1.0" encoding="ISO-8859-1"?><name>Tour des Écrins</name>';
    expect(decodeGpxBytes(latin1(xml))).toBe(xml);
  });

  it('reads valid UTF-8 as UTF-8 whatever the file claims, without its BOM', () => {
    const xml = '<?xml version="1.0" encoding="ISO-8859-1"?><name>Écrins</name>';
    expect(decodeGpxBytes(utf8(xml))).toBe(xml);
    expect(decodeGpxBytes(utf8('\ufeff' + xml))).toBe(xml);
  });

  it('reads UTF-16 by its byte-order mark', () => {
    const text = '\ufeff<gpx>É</gpx>';
    const units = Uint16Array.from(text, ch => ch.charCodeAt(0));
    expect(decodeGpxBytes(units.buffer)).toBe('<gpx>É</gpx>');
  });

  it('falls back to lenient UTF-8 for an unknown or missing encoding', () => {
    expect(decodeGpxBytes(latin1('<?xml version="1.0" encoding="x-none"?>É'))).toContain('\ufffd');
    expect(decodeGpxBytes(latin1('<gpx>É</gpx>'))).toContain('\ufffd');
  });
});

describe('explainImportError', () => {
  const xmlError = new Error(
    'Invalid GPX XML: This page contains the following errors:error on line 3 at column 41: AttValue\nBelow is a rendering'
  );
  const noPoints = new Error('GPX file contains no track or route points');

  it.each([
    ['', xmlError, /empty/],
    ['{"format":"tracknotes-trail","version":1}', xmlError, /Tracknotes export/],
    ['{"type":"FeatureCollection"}', xmlError, /JSON file/],
    ['PK\u0003\u0004', xmlError, /zipped/],
    ['\u000e\u0010\ufffd\u0007\u0000\u0000\u0000\u0000.FIT', xmlError, /FIT file/],
    ['<?xml version="1.0"?><kml xmlns="x">', noPoints, /KML file/],
    ['<TrainingCenterDatabase>', noPoints, /TCX file/],
    ['<!DOCTYPE html><html>', xmlError, /web page/],
    ['hello', xmlError, /not a GPX file/],
    ['<gpx><wpt lat="1" lon="2"/></gpx>', noPoints, /waypoints but no track/],
  ])('names what %j is', (text, err, expected) => {
    expect(explainImportError(text, err)).toMatch(expected);
  });

  it("says where a damaged GPX breaks, without the browser's own page text", () => {
    const message = explainImportError('<gpx><trk>', xmlError);
    expect(message).toContain('damaged or cut short (at line 3, column 41)');
    expect(message).not.toContain('This page contains');
  });

  it('passes on what the importer already words well', () => {
    expect(explainImportError('<gpx/>', new Error('Invalid lat value "x" on trkpt'))).toBe(
      'Invalid lat value "x" on trkpt'
    );
  });
});
