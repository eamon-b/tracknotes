/**
 * The navigation tools' lines on the map, as one GeoJSON collection for the
 * map's `guide-nav` source (`GuideMap` `navOverlay`): straight lines from the
 * hiker to the trail, to where they left it, to a chosen place, the two points
 * of a measurement, and a bearing line.
 *
 * Each feature carries its `kind`, which the map's layers colour and dash by.
 * Every line is a straight line, never a route: the readout beside it says so,
 * and nothing here knows what lies between the two ends.
 */

import type { Feature, FeatureCollection, LineString, Point } from 'geojson';
import { destinationPoint, type LatLon } from '@lib/nav-geometry';

export type NavLineKind = 'to-trail' | 'to-left' | 'goto' | 'measure' | 'landmark';

export interface NavOverlayInput {
  position: LatLon | null;
  /** Nearest point on the route, while off trail. */
  nearestOnTrail?: LatLon | null;
  /** The last on-trail fix, while off trail. */
  lastOnTrail?: LatLon | null;
  /** The place the hiker is going to. */
  target?: LatLon | null;
  /** The measuring tool's tapped points (0, 1 or 2). */
  measure?: readonly LatLon[];
  /** A bearing to draw from the position, and how far. */
  landmark?: { bearingDeg: number; lengthM: number } | null;
}

/** How far a landmark bearing line is drawn when the hiker does not say. */
export const LANDMARK_LINE_M = 5000;

export const EMPTY_NAV_OVERLAY: FeatureCollection = { type: 'FeatureCollection', features: [] };

function line(kind: NavLineKind, a: LatLon, b: LatLon): Feature<LineString> {
  return {
    type: 'Feature',
    id: `nav-${kind}`,
    geometry: {
      type: 'LineString',
      coordinates: [
        [a.lon, a.lat],
        [b.lon, b.lat],
      ],
    },
    properties: { kind },
  };
}

function point(kind: NavLineKind, p: LatLon, index: number): Feature<Point> {
  return {
    type: 'Feature',
    id: `nav-${kind}-pt-${index}`,
    geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
    properties: { kind },
  };
}

export function buildNavOverlay(input: NavOverlayInput): FeatureCollection {
  const features: Feature[] = [];
  const { position } = input;
  if (position) {
    if (input.nearestOnTrail) {
      features.push(line('to-trail', position, input.nearestOnTrail));
      features.push(point('to-trail', input.nearestOnTrail, 0));
    }
    if (input.lastOnTrail) {
      features.push(line('to-left', position, input.lastOnTrail));
      features.push(point('to-left', input.lastOnTrail, 0));
    }
    if (input.target) features.push(line('goto', position, input.target));
    if (input.landmark) {
      const end = destinationPoint(position, input.landmark.bearingDeg, input.landmark.lengthM);
      features.push(line('landmark', position, end));
    }
  }
  // The target's marker shows without a fix too: the hiker chose it.
  if (input.target) features.push(point('goto', input.target, 0));
  const m = input.measure ?? [];
  m.forEach((p, i) => features.push(point('measure', p, i)));
  if (m.length >= 2) features.push(line('measure', m[0], m[1]));
  return features.length === 0 ? EMPTY_NAV_OVERLAY : { type: 'FeatureCollection', features };
}
