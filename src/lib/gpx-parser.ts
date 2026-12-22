import type { GpxData, GpxTrack, GpxRoute, GpxWaypoint, GpxPoint, WaypointAccess } from './types';
import { isAccessMode, isStoreKind } from './types';
import { parseCoordinate } from './parse-coordinate';
import { defaultXmlAdapter, type XmlAdapter, type XmlNode } from './xml-adapter';

/**
 * Maximum number of track/route points accepted from a single GPX file: the
 * default `maxPointCount` of {@link parseGpx}'s limits.
 */
export const GPX_MAX_POINT_COUNT = 100000;

/** Maximum accepted GPX source size, measured in UTF-16 code units. */
export const GPX_MAX_FILE_SIZE = 50 * 1024 * 1024;

/**
 * Maximum number of `<wpt>`s accepted from a single GPX file. Every waypoint
 * is matched against the track while the trail is built (`findWaypointVisits`,
 * the off-trail distances), so they need a ceiling as much as the points do. The
 * largest curated trail (the CDT) has under 600; a file with more than this is
 * not a trail guide.
 */
export const GPX_MAX_WAYPOINT_COUNT = 20000;

/** Size/point caps applied while parsing untrusted GPX. 0 disables a cap. */
export interface GpxParseLimits {
  maxFileSize?: number;
  maxPointCount?: number;
  maxWaypointCount?: number;
}

/**
 * Parse GPX XML content into structured data.
 *
 * Supports:
 * - `<trk>` elements (tracks with track segments)
 * - `<rte>` elements (routes with route points)
 * - `<wpt>` elements (waypoints, including `<ele>` and `<type>`)
 *
 * Platform-neutral: XML access goes through an injected {@link XmlAdapter}, so
 * the same code runs under DOMParser (web), jsdom (build scripts) and
 * fast-xml-parser (React Native). With no adapter the platform DOMParser is
 * used.
 *
 * Coordinates are parsed strictly — a missing or unparseable `lat`/`lon`
 * throws rather than silently plotting the point at 0°N 0°E. Elevations keep
 * the historical lenient behaviour (`<ele>` absent ⇒ 0) because a missing
 * elevation is normal, not corrupt; such a track or route point is marked
 * `eleMissing`, so an import can tell it from sea level.
 */
export function parseGpx(xml: string, adapter?: XmlAdapter, limits?: GpxParseLimits): GpxData {
  const maxFileSize = limits?.maxFileSize ?? GPX_MAX_FILE_SIZE;
  if (maxFileSize > 0 && xml.length > maxFileSize) {
    throw new Error(`GPX file too large: ${xml.length} characters exceeds the ${maxFileSize} character limit`);
  }

  const doc = (adapter ?? defaultXmlAdapter())(xml);
  const maxPointCount = limits?.maxPointCount ?? GPX_MAX_POINT_COUNT;
  let pointCount = 0;
  const countPoints = (n: number): void => {
    pointCount += n;
    if (maxPointCount > 0 && pointCount > maxPointCount) {
      throw new Error(`GPX file has too many points: more than ${maxPointCount} track/route points`);
    }
  };

  // A field is read from the element's own child, never from anywhere inside
  // it: `<metadata><author><name>` is not the trail's name, and a nameless
  // `<trk>` must not take the name of its first `<trkpt>`.

  // Tracks (<trk> → <trkseg> → <trkpt>)
  const tracks: GpxTrack[] = doc.querySelectorAll('trk').map(trk => ({
    name: text(trk.childElement('name')) ?? '',
    segments: trk.querySelectorAll('trkseg').map(seg => {
      const trkpts = seg.querySelectorAll('trkpt');
      countPoints(trkpts.length);
      return { points: trkpts.map(pt => parsePoint(pt, 'trkpt')) };
    }),
  }));

  // Routes (<rte> → <rtept>)
  const routes: GpxRoute[] = doc.querySelectorAll('rte').map(rte => {
    const rtepts = rte.querySelectorAll('rtept');
    countPoints(rtepts.length);
    return {
      name: text(rte.childElement('name')) ?? '',
      points: rtepts.map(pt => parsePoint(pt, 'rtept')),
    };
  });

  // Waypoints (<wpt>)
  const wpts = doc.querySelectorAll('wpt');
  const maxWaypointCount = limits?.maxWaypointCount ?? GPX_MAX_WAYPOINT_COUNT;
  if (maxWaypointCount > 0 && wpts.length > maxWaypointCount) {
    throw new Error(`GPX file has too many waypoints: ${wpts.length} exceeds the ${maxWaypointCount} waypoint limit`);
  }
  const waypoints: GpxWaypoint[] = wpts.map(wpt => {
    // `<link>` carries a `<type>` of its own (a MIME type), which a descendant
    // search would find first.
    const explicitType = text(wpt.childElement('type'));
    const sym = text(wpt.childElement('sym'));
    return {
      lat: parseCoordinate(wpt.getAttribute('lat'), 'lat', 'wpt'),
      lon: parseCoordinate(wpt.getAttribute('lon'), 'lon', 'wpt'),
      ele: readElevation(wpt) ?? 0,
      name: text(wpt.childElement('name')) ?? '',
      desc: text(wpt.childElement('desc')) ?? '',
      type: explicitType ? explicitType : undefined,
      ...(sym ? { sym } : {}),
      ...parseWaypointAccess(wpt),
    };
  });

  const metadata = doc.querySelector('metadata');
  const metadataName = metadata ? text(metadata.childElement('name')) : null;

  return { tracks, routes, waypoints, metadataName };
}

function text(node: XmlNode | null): string | null {
  return node ? node.textContent : null;
}

/**
 * Read the optional `tn:` waypoint extensions (`docs/gpx-import.md`).
 *
 * Both XML backends ignore namespace prefixes and match the local name
 * case-sensitively, so `<tn:offTrailKm>` is found as `offTrailKm` under
 * DOMParser, jsdom and fast-xml-parser alike. The fields are read as direct
 * children of `<extensions>`; anything missing, blank or unreadable is simply
 * left off the waypoint, so a file carrying some other vendor's `<extensions>`
 * parses exactly as it did before.
 */
function parseWaypointAccess(wpt: XmlNode): WaypointAccess {
  const extensions = wpt.childElement('extensions');
  if (!extensions) return {};

  // textContent is untrimmed, and a generator that pretty-prints its XML puts a
  // newline and an indent either side of every value.
  const read = (tag: string): string | null => {
    const value = text(extensions.childElement(tag))?.trim();
    return value ? value : null;
  };

  const access: WaypointAccess = {};

  const offTrailKm = read('offTrailKm');
  if (offTrailKm !== null) {
    // Guarded like readElevation: a non-numeric value would otherwise reach
    // the resupply arithmetic as NaN.
    const km = parseFloat(offTrailKm);
    if (Number.isFinite(km)) access.offTrailKm = km;
  }

  const accessMode = read('accessMode');
  if (isAccessMode(accessMode)) access.accessMode = accessMode;

  const acceptsBoxes = read('acceptsBoxes');
  if (acceptsBoxes === 'true') access.acceptsBoxes = true;
  else if (acceptsBoxes === 'false') access.acceptsBoxes = false;

  const store = read('store');
  if (isStoreKind(store)) access.store = store;

  const accessName = read('accessName');
  if (accessName !== null) access.accessName = accessName;

  for (const key of ['offTrailAscentM', 'offTrailDescentM'] as const) {
    const metres = parseFloat(read(key) ?? '');
    if (Number.isFinite(metres) && metres >= 0) access[key] = metres;
  }

  return access;
}

/** Below any ground on Earth: the "no data" markers of terrain models (-9999, -32768) are. */
const NO_GROUND_BELOW_M = -1000;

/**
 * The element's own `<ele>` in metres, or null when it has none that reads as a
 * number, or a terrain model's "no data" marker. A non-numeric one (e.g. "N/A", "unknown") must not get through as
 * NaN, which would poison ascent totals and Naismith time estimates while
 * hasElevation's Number.isFinite check silently suppresses any warning.
 */
function readElevation(node: XmlNode): number | null {
  const value = parseFloat(text(node.childElement('ele')) ?? '');
  return Number.isFinite(value) && value > NO_GROUND_BELOW_M ? value : null;
}

function parsePoint(pt: XmlNode, context: string): GpxPoint {
  const ele = readElevation(pt);
  return {
    lat: parseCoordinate(pt.getAttribute('lat'), 'lat', context),
    lon: parseCoordinate(pt.getAttribute('lon'), 'lon', context),
    ele: ele ?? 0,
    time: text(pt.childElement('time')) || null,
    ...(ele === null ? { eleMissing: true as const } : {}),
  };
}

/**
 * Escape the five XML special characters. The one escaper for every GPX this
 * code writes — `generateGpx` here and the web trail page's export — so a
 * change to one cannot leave the other behind. `null`/`undefined` write as
 * nothing; anything else is stringified first.
 */
export function escapeXml(text: unknown): string {
  if (text == null) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Namespace for the Tracknotes `<wpt><extensions>` fields (off-trail access).
 * Declared on every generated `<gpx>` so a turn-off survives an export.
 */
export const TN_WAYPOINT_NAMESPACE = 'https://tracknotes.info/xmlschemas/gpx-waypoint/1';

/**
 * Serialise the off-trail access fields, or '' when the waypoint has none —
 * an empty `<extensions>` element is noise in every file that is just a track.
 */
function accessExtensionsXml(wpt: GpxWaypoint): string {
  const fields: string[] = [];
  if (wpt.offTrailKm !== undefined && Number.isFinite(wpt.offTrailKm)) {
    fields.push(`<tn:offTrailKm>${wpt.offTrailKm}</tn:offTrailKm>`);
  }
  if (wpt.accessMode) fields.push(`<tn:accessMode>${escapeXml(wpt.accessMode)}</tn:accessMode>`);
  if (wpt.acceptsBoxes !== undefined) {
    fields.push(`<tn:acceptsBoxes>${wpt.acceptsBoxes}</tn:acceptsBoxes>`);
  }
  if (wpt.store) fields.push(`<tn:store>${escapeXml(wpt.store)}</tn:store>`);
  if (wpt.accessName) fields.push(`<tn:accessName>${escapeXml(wpt.accessName)}</tn:accessName>`);
  for (const key of ['offTrailAscentM', 'offTrailDescentM'] as const) {
    const metres = wpt[key];
    if (metres !== undefined && Number.isFinite(metres)) fields.push(`<tn:${key}>${metres}</tn:${key}>`);
  }
  if (fields.length === 0) return '';

  return `    <extensions>
${fields.map(field => `      ${field}\n`).join('')}    </extensions>
`;
}

/**
 * Generate GPX XML from structured data. `extraTracks` are written after the
 * main track, one `<trk>` each (alternates, side trips), in the order given.
 */
export function generateGpx(
  trackName: string,
  points: GpxPoint[],
  waypoints: GpxWaypoint[],
  extraTracks: { name: string; points: GpxPoint[] }[] = []
): string {
  let xml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Tracknotes"
  xmlns="http://www.topografix.com/GPX/1/1"
  xmlns:tn="${TN_WAYPOINT_NAMESPACE}"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
`;

  // Add waypoints
  for (const wpt of waypoints) {
    xml += `  <wpt lat="${wpt.lat}" lon="${wpt.lon}">
`;
    if (Number.isFinite(wpt.ele) && wpt.ele !== 0) {
      xml += `    <ele>${wpt.ele}</ele>
`;
    }
    if (wpt.name) {
      xml += `    <name>${escapeXml(wpt.name)}</name>
`;
    }
    // Emit the classified type so an export → import round trip keeps it
    // instead of re-deriving it from the (already cleaned) name.
    if (wpt.type) {
      xml += `    <type>${escapeXml(wpt.type)}</type>
`;
    }
    if (wpt.desc) {
      xml += `    <desc>${escapeXml(wpt.desc)}</desc>
`;
    }
    xml += accessExtensionsXml(wpt);
    xml += `  </wpt>
`;
  }

  for (const track of [{ name: trackName, points }, ...extraTracks]) {
    xml += trackXml(track.name, track.points);
  }
  xml += `</gpx>`;

  return xml;
}

function trackXml(name: string, points: GpxPoint[]): string {
  let xml = `  <trk>
    <name>${escapeXml(name)}</name>
    <trkseg>
`;

  for (const pt of points) {
    xml += `      <trkpt lat="${pt.lat}" lon="${pt.lon}">
`;
    if (Number.isFinite(pt.ele) && pt.ele !== 0) {
      xml += `        <ele>${pt.ele}</ele>
`;
    }
    if (pt.time) {
      xml += `        <time>${escapeXml(pt.time)}</time>
`;
    }
    xml += `      </trkpt>
`;
  }

  xml += `    </trkseg>
  </trk>
`;
  return xml;
}
