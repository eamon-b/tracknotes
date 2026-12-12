/**
 * From a built Tracknotes trail (`public/data/generated/<trail>.json`) to the
 * FIT encoder's input: which points, which waypoints, and which course point
 * type each waypoint type becomes.
 *
 * POIs are deliberately not read: they are never waypoints (CLAUDE.md).
 */

import type { WaypointType } from '../../../src/lib/waypoint-taxonomy';
import type { CoursePointType, FitCourseInput, FitCoursePoint, FitCourseTiming } from './fit-course';

/**
 * One course point type per waypoint type; the `Record` makes a new waypoint
 * type a compile error here until it is given one.
 *
 * A `-access` type is a turn-off, not the place: the water, hut or shop is
 * somewhere else, so it never gets that place's icon. It is `generic`, and the
 * waypoint's own name ("Katoomba (2 km east)") carries the meaning.
 */
export const COURSE_POINT_FOR_WAYPOINT: Record<WaypointType, CoursePointType> = {
  campsite: 'campsite',
  hut: 'shelter',
  water: 'water',
  'water-tank': 'water',
  town: 'service',
  resupply: 'store',
  food: 'food',
  accommodation: 'shelter',
  'caravan-park': 'campsite',
  teahouse: 'shelter',
  'town-access': 'generic',
  'resupply-access': 'generic',
  'food-access': 'generic',
  'hut-access': 'generic',
  'campsite-access': 'generic',
  'accommodation-access': 'generic',
  'caravan-park-access': 'generic',
  'teahouse-access': 'generic',
  trailhead: 'generic',
  'road-crossing': 'crossing',
  'inlet-crossing': 'crossing',
  gap: 'alert',
  junction: 'generic',
  milestone: 'mileMarker',
  'side-trip': 'generic',
  mountain: 'summit',
  beach: 'generic',
  endpoint: 'generic',
  poi: 'generic',
  waypoint: 'generic',
};

/** Stored data may carry a type the taxonomy no longer lists; it is `generic`. */
export function coursePointTypeForWaypoint(type: string): CoursePointType {
  if (Object.prototype.hasOwnProperty.call(COURSE_POINT_FOR_WAYPOINT, type)) {
    return COURSE_POINT_FOR_WAYPOINT[type as WaypointType];
  }
  // `water-access` is not in the taxonomy's list but is in the data; it is a turn-off like the others.
  return 'generic';
}

/** The parts of a built trail this reads. */
export interface BuiltTrail {
  config: { name: string };
  track: {
    points: Array<{ lat: number; lon: number; ele?: number | null; dist: number }>;
    breaks?: Array<{ index: number }>;
  };
  waypoints: Array<{ name: string; lat: number; lon: number; type: string; trackIndex: number }>;
}

export interface CourseSliceOptions {
  /** Course name; defaults to the trail's. */
  name?: string;
  /** Route km to start and end at. Defaults to the whole trail. */
  fromKm?: number;
  toKm?: number;
  startTime: number;
  /** The hiker's pace. No default, by design. */
  timing?: FitCourseTiming;
  /**
   * Put each course point at the route point it projects to (`trackIndex`)
   * rather than at the waypoint's own coordinates. Default true: a watch counts
   * down to a course point *along the course*.
   */
  snapToRoute?: boolean;
}

/** The course for a whole trail or the stretch of it between two route km. */
export function courseFromTrail(trail: BuiltTrail, options: CourseSliceOptions): FitCourseInput {
  const all = trail.track.points;
  const fromKm = options.fromKm ?? -Infinity;
  const toKm = options.toKm ?? Infinity;
  let start = 0;
  while (start < all.length - 1 && all[start].dist < fromKm) start++;
  let end = all.length; // exclusive
  while (end > start + 1 && all[end - 1].dist > toKm) end--;
  const points = all.slice(start, end);

  const breaks = (trail.track.breaks ?? []).map(b => b.index - start).filter(i => i > 0 && i < points.length);

  const snap = options.snapToRoute !== false;
  const coursePoints: FitCoursePoint[] = [];
  for (const waypoint of trail.waypoints) {
    if (waypoint.trackIndex < start || waypoint.trackIndex >= end) continue;
    const on = all[waypoint.trackIndex];
    coursePoints.push({
      lat: snap ? on.lat : waypoint.lat,
      lon: snap ? on.lon : waypoint.lon,
      dist: on.dist,
      name: waypoint.name,
      type: coursePointTypeForWaypoint(waypoint.type),
    });
  }

  return {
    name: options.name ?? trail.config.name,
    points,
    breaks,
    coursePoints,
    startTime: options.startTime,
    timing: options.timing,
  };
}
