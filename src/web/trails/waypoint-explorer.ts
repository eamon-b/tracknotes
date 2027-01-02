/**
 * What makes the trail page's waypoint table a way around the trail: it ties
 * the rows to the map and the elevation profile, and measures between them.
 *
 * - Pointing at a row (or reaching it by keyboard) marks the place on the map
 *   and the profile, and lights the leg that leads to it on both.
 * - The profile shades the stretch the rows on screen cover, and ticks every
 *   place the list shows.
 * - "Measure from here" pins one place; every row then says how far it is from
 *   there, and the walk to the row pointed at (or opened) is drawn and totalled.
 * - The search box and "Only what's on the map" narrow the rows on screen.
 *   They are a view over the family filter: legs, summary and CSV do not move.
 *
 * The viewer owns the trail, the map and the table's markup; this reads the
 * rendered rows and is told when they change. No Leaflet types beyond the few
 * calls it makes, and every one is skipped when there is no map.
 */

import type * as Leaflet from 'leaflet';
import { findNearestByDistance, type ElevationPoint } from '@lib/track-geometry';
import { nameMatches, nameQuery } from '@lib/name-filter';
import { sliceAcrossRouteBreaks } from '@lib/route-breaks';
import {
  BEHIND_NEED_LABELS,
  LEVEL_NEED_LABELS,
  NEXT_NEED_LABELS,
  nextPlaces,
  sectionBetween,
  stretchShape,
  type LegWaypoint,
  type NextNeed,
  type PlaceAt,
  type Section,
} from '@lib/waypoint-legs';
import { ownWaterText, waterPlaceNote, type WaterPlace } from '@lib/recorded-water';
import { waypointFamily } from '@lib/waypoint-glyphs';
import { escapeHtml } from '../web-utils';
declare const L: typeof Leaflet;

interface ExplorerPoint extends ElevationPoint {
  lat: number;
  lon: number;
}

export interface ExplorerWaypoint extends LegWaypoint {
  id?: string;
  lat: number;
  lon: number;
  elevation?: number;
}

/** What the viewer lends the explorer. Read on every use: a direction flip swaps the trail. */
export interface ExplorerHost {
  map(): Leaflet.Map | null;
  waypoints(): readonly ExplorerWaypoint[];
  points(): ExplorerPoint[];
  /** The map's copy of the route, thinned on a long trail, and where it breaks. */
  line(): { points: ExplorerPoint[]; breakStarts: ReadonlySet<number> };
  totalKm(): number;
  /** False for a route imported without heights: they are stored as 0, which is not a climb of 0 m. */
  hasElevation(): boolean;
  /** The profile's plot area, in CSS px inside `.elevation-profile`. */
  plot(): { left: number; width: number; top: number; height: number };
  marker(row: HTMLElement): Leaflet.Marker | undefined;
  markers(): Iterable<{ marker: Leaflet.Marker; row: string }>;
  showProfileReading(km: number, elevation: number, name?: string): void;
  clearProfileReading(): void;
  /** The page's layout changed: refit the map and redraw the profile. */
  relayout(): void;
}

/** Widths from which the map and profile stand beside the list. Matches trail-page.css. */
const SIDE_BY_SIDE = '(min-width: 1024px)';
const VIEW_STORAGE_KEY = 'tracknotes-waypoint-view';

type ListView = 'list' | 'table';

interface RowInfo {
  el: HTMLElement;
  name: string;
  km: number | null;
  lat: number;
  lon: number;
}

const matches = (query: string): boolean => typeof window.matchMedia === 'function' && window.matchMedia(query).matches;

/** Smooth, unless the reader has asked for less motion. */
export function scrollBehavior(): ScrollBehavior {
  return matches('(prefers-reduced-motion: reduce)') ? 'auto' : 'smooth';
}

const signed = (label: string, metres: number | null): string =>
  metres == null ? '' : ` · ${label} ${Math.round(metres).toLocaleString('en')} m`;

/** "28.0 km · ↑ 400 m · ↓ 600 m", leaving out what the data does not carry. */
export function sectionFigures(
  section: Pick<Section<unknown>, 'km' | 'ascent' | 'descent'>,
  hasElevation: boolean
): string {
  if (!hasElevation) return `${section.km.toFixed(1)} km`;
  return `${section.km.toFixed(1)} km${signed('↑', section.ascent)}${signed('↓', section.descent)}`;
}

/** How far a row is from the pinned place: "28.0 km on", "7.4 km back", or level with it. */
export function fromAnchorLabel(anchorKm: number, km: number): string {
  const d = km - anchorKm;
  if (Math.abs(d) < 0.05) return 'level';
  return `${Math.abs(d).toFixed(1)} km ${d > 0 ? 'on' : 'back'}`;
}

/** "14.4 km", in metres where a tenth of a km says too little. */
function shortDistance(km: number): string {
  return km < 0.1 ? `${Math.max(1, Math.round(km * 1000))} m` : `${km.toFixed(1)} km`;
}

/**
 * The little profile beside a leg: the ground from the previous row to this
 * one, filling its box from the leg's low point to its high one. A leg with
 * under a quarter of the trail's relief is drawn against that quarter instead,
 * so a flat leg looks flat rather than like a mountain range.
 */
export function legShapeSvg(
  points: readonly ExplorerPoint[],
  startKm: number,
  endKm: number,
  scale: { min: number; max: number },
  breakStarts: ReadonlySet<number>
): string {
  const pieces = stretchShape(points, startKm, endKm, 40, breakStarts);
  if (pieces.length === 0) return '';
  const heights = pieces.flat().map(p => p.ele);
  const low = Math.min(...heights);
  const range = Math.max(Math.max(...heights) - low, (scale.max - scale.min) / 4, 1);
  const xy = (x: number, ele: number) => `${(x * 100).toFixed(1)} ${(22 - ((ele - low) / range) * 20).toFixed(1)}`;
  const line = pieces.map(p => `M${p.map(s => xy(s.x, s.ele)).join('L')}`).join('');
  const area = pieces
    .map(p => {
      const [a, b] = [p[0], p[p.length - 1]];
      return `M${(a.x * 100).toFixed(1)} 24L${p.map(s => xy(s.x, s.ele)).join('L')}L${(b.x * 100).toFixed(1)} 24Z`;
    })
    .join('');
  return `<svg class="wp-leg-shape" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true"><path class="wp-leg-area" d="${area}"/><path class="wp-leg-line" d="${line}"/></svg>`;
}

/** What is recorded of an opened place's own water, said first: what comes next would read as none until then. */
export function ownWaterHtml(place: WaterPlace): string {
  const own = ownWaterText(place);
  return own ? `<p class="wp-own-water">${escapeHtml(own)}</p>` : '';
}

/** The facts and actions an opened waypoint row adds: what comes next, and measuring. */
export function waypointFactsHtml(
  waypoints: readonly ExplorerWaypoint[],
  index: number,
  totalKm: number,
  hasElevation: boolean
): string {
  const wp = waypoints[index];
  if (wp?.totalDistance == null) return '';
  const line = (need: NextNeed, label: string, value: string) =>
    `<li class="wp-next wp-next-${need}"><span class="wp-next-label">${label}</span> <span>${value}</span></li>`;
  // What the record says of a hut's water, or against a water waypoint's.
  const recorded = (need: NextNeed, waypoint: ExplorerWaypoint) => {
    const note = need === 'water' ? waterPlaceNote(waypoint) : null;
    return note ? ` <span class="wp-next-km">${escapeHtml(note)}</span>` : '';
  };
  const link = (need: NextNeed, { waypoint, index: at }: PlaceAt<ExplorerWaypoint>, away: string) =>
    `<button type="button" class="wp-goto" data-goto-index="${at}">${escapeHtml(waypoint.name || 'Unnamed')}</button>${away && ` <span class="wp-next-km">${away}</span>`}${recorded(need, waypoint)}`;
  const next = nextPlaces(waypoints, index)
    .map(({ need, level, next: ahead, behind }) => {
      const onward = ahead
        ? link(need, ahead, shortDistance(ahead.km))
        : '<span class="wp-next-none">no trail waypoint further on</span>';
      return (
        // First, as the nearer of the two.
        (level ? line(need, LEVEL_NEED_LABELS[need], link(need, level, '')) : '') +
        (behind ? line(need, BEHIND_NEED_LABELS[need], link(need, behind, `${shortDistance(behind.km)} back`)) : '') +
        line(need, NEXT_NEED_LABELS[need], onward)
      );
    })
    .join('');
  const fromStart = sectionFigures(
    {
      km: wp.totalDistance,
      ascent: wp.totalAscent ?? null,
      descent: wp.totalDescent ?? null,
    },
    hasElevation
  );
  const toEnd = Math.max(0, totalKm - wp.totalDistance);
  return `
    <ul class="wp-next-list">${next}</ul>
    <p class="wp-position">From the start: ${fromStart}. To the end: ${toEnd.toFixed(1)} km.</p>`;
}

export interface WaypointExplorer {
  /** The table was rendered again. */
  rowsChanged(): void;
  /** Markers were drawn again, without the rows changing. */
  markersChanged(): void;
  /** The profile was drawn again (its size, scale or trail changed). */
  profileChanged(): void;
  /** The trail was flipped: carry the pinned place over to the new km. */
  trailChanged(): void;
  /** A row was opened or closed. */
  selectionChanged(index: number | null): void;
  /** Undo whatever hides this row, short of the family filter. */
  reveal(row: HTMLElement): void;
  /** Mark the row for a place pointed at on the map; `scroll` brings it into view. */
  linkRow(row: HTMLElement | null, scroll?: boolean): void;
  /** Mark the row nearest a km (the profile's reading). */
  linkKm(km: number | null): void;
  scrollToKm(km: number, behavior?: ScrollBehavior): void;
  /** Whether the map stands beside the list, so using one never leaves the other. */
  sideBySide(): boolean;
  /** Whether the profile is pinned over the list, with the map scrolled away (phones). */
  profilePinned(): boolean;
  /** Fit the map to the stretch from the pinned place to this one; false when not measuring. */
  fitMeasured(index: number): boolean;
  /** Whether the list is showing only what is on the map, which must then not move. */
  followsMap(): boolean;
}

function storedView(): ListView {
  try {
    return localStorage.getItem(VIEW_STORAGE_KEY) === 'table' ? 'table' : 'list';
  } catch {
    return 'list';
  }
}

function showView(view: ListView): void {
  document.querySelector('.trail-explorer')?.classList.toggle('is-table', view === 'table');
  for (const button of document.querySelectorAll<HTMLElement>('#waypoint-view [data-view]')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === view));
  }
}

/** Lay the page out as the reader last had it. Call it before anything measures the page. */
export function applyStoredView(): void {
  showView(storedView());
}

export function initWaypointExplorer(host: ExplorerHost): WaypointExplorer {
  const container = document.getElementById('waypoints-container')!;
  const explorer = document.querySelector<HTMLElement>('.trail-explorer');
  const profile = document.querySelector<HTMLElement>('.elevation-profile');
  const search = document.getElementById('waypoint-search') as HTMLInputElement | null;
  const onMap = document.getElementById('waypoint-on-map') as HTMLInputElement | null;
  const viewGroup = document.getElementById('waypoint-view');
  const bar = document.getElementById('waypoint-measure');
  const none = document.getElementById('waypoint-no-match');
  const count = document.getElementById('waypoint-filter-count');

  let rows: RowInfo[] = [];
  /** `rows` that are shown and sit on the route, in km order. */
  let onRoute: RowInfo[] = [];
  let anchor: ExplorerWaypoint | null = null;
  let selected: number | null = null;
  let pointed: number | null = null;
  let linked: HTMLElement | null = null;
  let markedMarker: HTMLElement | null = null;
  let stretchLine: Leaflet.LayerGroup | null = null;
  let view = storedView();

  const sideBySide = (): boolean => view === 'list' && !!explorer && matches(SIDE_BY_SIDE);

  // === The layer over the elevation profile ===

  const overlay = document.createElement('div');
  overlay.className = 'profile-overlay';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML =
    '<div class="profile-band profile-in-view" hidden></div><div class="profile-band profile-stretch" hidden></div><div class="profile-ticks"></div>';
  profile?.appendChild(overlay);
  const [inViewBand, stretchBand, ticks] = [...overlay.children] as HTMLElement[];

  const xOf = (km: number): number => {
    const plot = host.plot();
    return plot.left + (Math.min(Math.max(km, 0), host.totalKm()) / (host.totalKm() || 1)) * plot.width;
  };
  const placeBand = (band: HTMLElement, range: [number, number] | null): void => {
    band.hidden = !range;
    if (!range) return;
    const plot = host.plot();
    const [x1, x2] = [xOf(range[0]), xOf(range[1])];
    band.style.left = `${x1}px`;
    band.style.width = `${Math.max(3, x2 - x1)}px`;
    band.style.top = `${plot.top}px`;
    band.style.height = `${plot.height}px`;
  };

  /** One tick per place the list shows, along the foot of the profile. */
  function drawTicks(): void {
    const plot = host.plot();
    ticks.style.top = `${plot.top + plot.height - 7}px`;
    let lastX = -Infinity;
    ticks.innerHTML = onRoute
      .filter(row => row.el.dataset.waypointIndex != null)
      .map(row => {
        const x = xOf(row.km!);
        // Closer than this they are one mark, and a long trail has hundreds.
        if (x - lastX < 3) return '';
        lastX = x;
        return `<i class="wp-fam-${waypointFamily(row.el.dataset.type)}" style="left:${x.toFixed(1)}px"></i>`;
      })
      .join('');
  }

  /** Shade the stretch of trail the rows on screen cover. */
  function drawInView(): void {
    const top = Math.max(0, profilePinned() ? profile!.getBoundingClientRect().bottom : 0);
    const bottom = window.innerHeight;
    // The rows run down the page in order, so the ends can be searched for.
    const firstPast = (edge: number, side: 'top' | 'bottom'): number => {
      let lo = 0;
      let hi = onRoute.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (onRoute[mid].el.getBoundingClientRect()[side] <= edge) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const first = firstPast(top, 'bottom');
    const last = firstPast(bottom, 'top') - 1;
    placeBand(inViewBand, first <= last && onRoute[first] ? [onRoute[first].km!, onRoute[last].km!] : null);
  }

  // === A stretch, on the map and the profile at once ===

  function showStretch(range: [number, number] | null): void {
    placeBand(stretchBand, range);
    const map = host.map();
    if (stretchLine && map) map.removeLayer(stretchLine);
    stretchLine = null;
    if (!range || !map || range[1] - range[0] <= 0) return;
    const { points, breakStarts } = host.line();
    const pieces = sliceAcrossRouteBreaks(
      points,
      findNearestByDistance(points, range[0]),
      findNearestByDistance(points, range[1]),
      breakStarts
    );
    stretchLine = L.layerGroup(
      pieces
        .filter(piece => piece.length > 1)
        .map(piece =>
          L.polyline(
            piece.map(p => [p.lat, p.lon] as [number, number]),
            { className: 'waypoint-stretch-line', weight: 10, opacity: 0.55, interactive: false }
          )
        )
    ).addTo(map);
  }

  const legOf = (row: HTMLElement): [number, number] | null => {
    const { legStart, km } = row.dataset;
    return legStart == null || km == null ? null : [Number(legStart), Number(km)];
  };

  /** Tell the rows how tall the bars pinned above them are, so a scroll lands clear of them. */
  function measurePins(): void {
    const pinned = sideBySide() ? [document.querySelector('.list-controls')] : [profile, bar];
    const height = pinned.reduce((sum, el) => sum + (el?.getBoundingClientRect().height ?? 0), 0);
    explorer?.style.setProperty('--list-pin', `${Math.ceil(height)}px`);
  }

  /** The place being measured to: the row pointed at, else the one open. */
  function drawMeasure(): void {
    const waypoints = host.waypoints();
    const target = waypoints[pointed ?? selected ?? -1];
    const section = anchor && target && target !== anchor ? sectionBetween(anchor, target) : null;
    if (bar) {
      bar.hidden = !anchor;
      const text = bar.querySelector<HTMLElement>('.measure-text');
      if (text && anchor) {
        const name = (wp: ExplorerWaypoint) => escapeHtml(wp.name || 'Unnamed');
        text.innerHTML = section
          ? `<strong>${name(section.from)} → ${name(section.to)}</strong> <span>${sectionFigures(section, host.hasElevation())}</span>`
          : `<strong>Measuring from ${name(anchor)}</strong> <span>Pick another place.</span>`;
      }
    }
    measurePins();
    if (section) return showStretch([section.from.totalDistance!, section.to.totalDistance!]);
    const row = pointed == null ? null : document.getElementById(`waypoint-row-${pointed}`);
    showStretch(row ? legOf(row) : null);
  }

  /** Say on every row how far it is from the pinned place. */
  function labelRows(): void {
    container.classList.toggle('is-measuring', !!anchor);
    for (const { el, km } of rows) {
      if (el.dataset.waypointIndex == null) continue;
      const cell = el.querySelector<HTMLElement>('.wp-total');
      cell?.querySelector('.wp-from')?.remove();
      const isAnchor = !!anchor && host.waypoints()[Number(el.dataset.waypointIndex)] === anchor;
      el.classList.toggle('is-anchor', isAnchor);
      if (!cell || !anchor || km == null) continue;
      const label = document.createElement('span');
      label.className = 'wp-from';
      label.textContent = isAnchor ? 'from here' : fromAnchorLabel(anchor.totalDistance!, km);
      cell.append(label);
    }
  }

  function setAnchor(next: ExplorerWaypoint | null): void {
    anchor = next?.totalDistance == null ? null : next;
    labelRows();
    drawMeasure();
    for (const button of container.querySelectorAll<HTMLElement>('[data-measure-index]')) {
      const on = !!anchor && host.waypoints()[Number(button.dataset.measureIndex)] === anchor;
      button.setAttribute('aria-pressed', String(on));
      button.textContent = on ? 'Stop measuring' : 'Measure from here';
    }
  }

  // === Pointing ===

  function linkRow(row: HTMLElement | null, scroll = false): void {
    if (linked !== row) {
      linked?.classList.remove('is-linked');
      row?.classList.add('is-linked');
      linked = row;
    }
    if (row && scroll) row.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest' });
  }

  function markMarker(row: HTMLElement | null): void {
    markedMarker?.classList.remove('is-pointed');
    const marker = row ? host.marker(row) : undefined;
    markedMarker = marker?.getElement() ?? null;
    markedMarker?.classList.add('is-pointed');
  }

  function point(row: HTMLElement | null): void {
    linkRow(null);
    markMarker(row);
    const index = row?.dataset.waypointIndex;
    pointed = index == null ? null : Number(index);
    const wp = pointed == null ? undefined : host.waypoints()[pointed];
    if (wp?.totalDistance != null) {
      const points = host.points();
      const ele = wp.elevation ?? points[findNearestByDistance(points, wp.totalDistance)]?.ele ?? 0;
      host.showProfileReading(wp.totalDistance, ele, wp.name);
    } else host.clearProfileReading();
    drawMeasure();
  }

  const PLACE_ROW = 'tr[data-waypoint-index], tr[data-off-trail-index], tr[data-poi-key]';
  let hovered: HTMLElement | null = null;
  container.addEventListener('pointerover', e => {
    // A finger has no hover: on a phone a tap opens the row, and that selects it.
    if (e.pointerType === 'touch') return;
    const row = (e.target as HTMLElement).closest<HTMLElement>(PLACE_ROW);
    if (row === hovered) return;
    hovered = row;
    point(row);
  });
  container.addEventListener('pointerleave', () => {
    if (!hovered) return;
    hovered = null;
    point(null);
  });
  container.addEventListener('focusin', e => {
    const target = e.target as HTMLElement;
    let focusVisible = true;
    try {
      focusVisible = target.matches(':focus-visible');
    } catch {
      // An older browser without the selector: treat every focus as a keyboard's.
    }
    if (focusVisible && target.matches(PLACE_ROW)) point(target);
  });
  container.addEventListener('focusout', e => {
    if ((e.target as HTMLElement).matches(PLACE_ROW) && !hovered) point(null);
  });

  // === Narrowing the rows ===

  /** Where a search looked: the family filter and the map can each hide a match. */
  function searchedIn(): string {
    const filter = document.querySelector<HTMLElement>('#waypoint-filter [data-filter][aria-pressed="true"]');
    const family = filter && filter.dataset.filter !== 'all' ? `under “${filter.textContent?.trim()}”` : '';
    return [family, onMap?.checked ? 'on this part of the map' : ''].filter(Boolean).join(' ') || 'here';
  }

  /** Fade the markers of places the list is not showing. */
  function dimMarkers(): void {
    const listed = new Set(
      rows.filter(r => !r.el.classList.contains('is-filtered-out')).map(r => r.el.id || r.el.dataset.poiKey)
    );
    for (const { marker, row } of host.markers()) marker.getElement()?.classList.toggle('is-dimmed', !listed.has(row));
  }

  function applyVisibility(): void {
    const query = nameQuery(search?.value ?? '');
    const bounds = onMap?.checked ? host.map()?.getBounds() : undefined;
    let shown = 0;
    let total = 0;
    let anyShown = false;
    for (const row of rows) {
      const visible = nameMatches(row.name, query) && (!bounds || bounds.contains([row.lat, row.lon]));
      row.el.classList.toggle('is-filtered-out', !visible);
      const detail = row.el.nextElementSibling;
      if (detail?.matches('.waypoint-detail-row, .variant-detail-row')) {
        detail.classList.toggle('is-filtered-out', !visible);
      }
      anyShown ||= visible;
      if (row.el.dataset.waypointIndex != null) {
        total++;
        if (visible) shown++;
      }
    }
    const narrowed = query !== '' || !!bounds;
    // The legs lead from rows that may now be hidden, so they are put away.
    container.classList.toggle('is-narrowed', narrowed);
    if (count) {
      if (narrowed) count.textContent = `${shown} of ${total} waypoints`;
      else if (count.dataset.label != null) count.textContent = count.dataset.label;
    }
    if (none) {
      none.hidden = anyShown || rows.length === 0;
      none.textContent = query
        ? `No place ${searchedIn()} is called “${search!.value.trim()}”.`
        : 'Nothing listed is on this part of the map.';
    }

    // The off-trail places have a heading of their own, which counts them.
    const heading = container.querySelector<HTMLElement>('.off-trail-header-row');
    if (heading) {
      const offTrail = rows.filter(r => r.el.dataset.offTrailIndex != null);
      const left = offTrail.filter(r => !r.el.classList.contains('is-filtered-out')).length;
      heading.classList.toggle('is-filtered-out', left === 0);
      heading.querySelector('.off-trail-count')!.textContent = narrowed
        ? `(${left} of ${offTrail.length})`
        : `(${offTrail.length})`;
    }

    dimMarkers();

    onRoute = rows.filter(r => r.km != null && !r.el.classList.contains('is-filtered-out'));
    drawTicks();
    drawInView();
  }

  search?.addEventListener('input', applyVisibility);
  onMap?.addEventListener('change', applyVisibility);
  host.map()?.on('moveend', () => {
    if (onMap?.checked) applyVisibility();
  });
  const mapLabel = onMap?.closest('label');
  if (mapLabel) mapLabel.hidden = !host.map();

  // === List or full table ===

  function setView(next: ListView): void {
    view = next;
    showView(next);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // Best effort: the page just forgets.
    }
    host.relayout();
  }
  viewGroup?.addEventListener('click', e => {
    const next = (e.target as HTMLElement).closest<HTMLElement>('[data-view]')?.dataset.view;
    if ((next === 'list' || next === 'table') && next !== view) setView(next);
  });

  // === The rest of the wiring ===

  container.addEventListener('click', e => {
    const measure = (e.target as HTMLElement).closest<HTMLElement>('[data-measure-index]');
    if (!measure) return;
    const wp = host.waypoints()[Number(measure.dataset.measureIndex)];
    setAnchor(wp && wp !== anchor ? wp : null);
  });
  bar?.querySelector('.measure-clear')?.addEventListener('click', () => setAnchor(null));

  let frame = 0;
  window.addEventListener(
    'scroll',
    () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        drawInView();
      });
    },
    { passive: true }
  );

  function profilePinned(): boolean {
    if (!profile || !explorer || sideBySide() || view === 'table') return false;
    if (getComputedStyle(profile).position !== 'sticky') return false;
    // Pinned once the list has come up to it; before that the map is in reach.
    return container.getBoundingClientRect().top < window.innerHeight / 2 && profile.getBoundingClientRect().top < 1;
  }

  const nearestRow = (km: number): RowInfo | undefined =>
    onRoute.reduce<RowInfo | undefined>(
      (best, row) => (!best || Math.abs(row.km! - km) < Math.abs(best.km! - km) ? row : best),
      undefined
    );

  return {
    rowsChanged() {
      rows = [...container.querySelectorAll<HTMLElement>('tr[data-name]')]
        // An alternate's own waypoints sit in a table inside its row's detail.
        .filter(el => !el.closest('.variant-detail-row'))
        .map(el => ({
          el,
          name: el.dataset.name!,
          km: el.dataset.km == null ? null : Number(el.dataset.km),
          lat: Number(el.dataset.lat),
          lon: Number(el.dataset.lon),
        }));
      hovered = linked = null;
      pointed = selected = null;
      markMarker(null);
      host.clearProfileReading();
      labelRows();
      drawMeasure();
      applyVisibility();
    },
    markersChanged: dimMarkers,
    profileChanged() {
      drawTicks();
      drawInView();
      drawMeasure();
    },
    trailChanged() {
      if (!anchor) return;
      const old = anchor;
      // Reversing builds new waypoint objects; an id, or the spot and name, finds this one again.
      anchor =
        host
          .waypoints()
          .find(wp => (old.id ? wp.id === old.id : wp.name === old.name && wp.lat === old.lat && wp.lon === old.lon)) ??
        null;
    },
    selectionChanged(index) {
      selected = index;
      if (index != null) pointed = null;
      setAnchor(anchor);
      if (index == null) return;
      const wp = host.waypoints()[index];
      if (wp?.totalDistance != null) host.showProfileReading(wp.totalDistance, wp.elevation ?? 0, wp.name);
    },
    reveal(row) {
      if (!row.classList.contains('is-filtered-out')) return;
      if (search) search.value = '';
      if (onMap) onMap.checked = false;
      applyVisibility();
    },
    linkRow(row, scroll) {
      linkRow(row, scroll);
    },
    linkKm(km) {
      linkRow(km == null ? null : (nearestRow(km)?.el ?? null));
    },
    scrollToKm(km, behavior = scrollBehavior()) {
      const row = nearestRow(km);
      if (!row) return;
      linkRow(row.el);
      row.el.scrollIntoView({ behavior, block: 'start' });
    },
    sideBySide,
    profilePinned,
    fitMeasured(index) {
      const wp = host.waypoints()[index];
      const map = host.map();
      if (!anchor || !map || !wp || wp === anchor) return false;
      const section = sectionBetween(anchor, wp);
      if (!section) return false;
      const { points } = host.line();
      const stretch = points.slice(
        findNearestByDistance(points, section.from.totalDistance!),
        findNearestByDistance(points, section.to.totalDistance!) + 1
      );
      const bounds = L.latLngBounds([
        [anchor.lat, anchor.lon],
        [wp.lat, wp.lon],
      ]);
      for (const p of stretch) bounds.extend([p.lat, p.lon]);
      // Room above for the popup that opens on the place.
      map.fitBounds(bounds, { paddingTopLeft: [40, 170], paddingBottomRight: [40, 40] });
      return true;
    },
    followsMap: () => !!onMap?.checked,
  };
}
