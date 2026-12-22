/**
 * The parts of the landing page that are also drawn at build time: the filter
 * bar, the curated cards and their Country → State groups, and the jump links.
 *
 * `index.ts` draws them in the browser; the `landing-static` plugin in
 * `vite.config.ts` puts the same markup into `index.html`, so the trail list
 * is there before (or without) any script. The Vite config imports this file,
 * so it and everything it imports uses relative paths, not `@lib`, and touches
 * no DOM. Every string from data goes through `escapeHtml`.
 */

import { LENGTH_BANDS, type LengthBand, type TrailGroupCountry, type TrailSort } from '../lib/trail-regions';
import { placeLabel } from './community-labels';
import { escapeHtml } from './web-utils';

/** One entry of `data/generated/index.json` (written by scripts/build-trails.ts). */
export interface CuratedTrailEntry {
  id: string;
  name: string;
  shortName: string;
  lengthKm: number;
  region?: string;
  country?: string | null;
  states?: string[];
  featured?: boolean;
  /** The route's first point; absent in an index built before it was added. */
  start?: { lat: number; lon: number };
}

export interface ListFilterState {
  query: string;
  bands: LengthBand[];
  sort: TrailSort;
}

export const DEFAULT_FILTER: ListFilterState = { query: '', bands: [], sort: 'name' };

export const SORTS: { id: TrailSort; label: string }[] = [
  { id: 'name', label: 'Name' },
  { id: 'length', label: 'Shortest first' },
  { id: 'length-desc', label: 'Longest first' },
];

/** "688.3 km", "426 km". */
export function lengthText(km: number): string {
  if (!Number.isFinite(km)) return '— km';
  return `${Number(km.toFixed(1)).toString()} km`;
}

/**
 * "Victoria, New South Wales, ACT" for a trail; the country when it has no
 * states. The country is left off inside a country group, whose heading says it.
 */
export function placeText(
  country: string | null | undefined,
  states: readonly string[] | null | undefined,
  withCountry = false
): string {
  return placeLabel(country, states, withCountry);
}

/**
 * A curated trail's card. Inside a country group it says the trail's own
 * region ("Fiordland National Park (Southland)"): the heading above already
 * gives the state. The Featured row (`withCountry`) has no such heading.
 */
export function renderCuratedCard(trail: CuratedTrailEntry, withCountry = false): string {
  const place = (!withCountry && trail.region) || placeText(trail.country, trail.states, withCountry);
  return `
    <a href="./trails/${encodeURIComponent(trail.id)}/" class="trail-card list-card">
      <span class="list-card-title">${escapeHtml(trail.name)}</span>
      <span class="trail-meta">
        <span class="trail-length">${escapeHtml(lengthText(trail.lengthKm))}</span>
        ${place ? `<span class="trail-place">${escapeHtml(place)}</span>` : ''}
      </span>
    </a>`;
}

/** The key a country's `<details>` is remembered by while the page is open. */
export function groupKey(tier: string, country: string): string {
  return `${tier}:${country}`;
}

/** The element id of a country's group, for the jump links. */
export function groupId(tier: string, country: string): string {
  return `${tier}-${country.toLowerCase()}`;
}

export interface JumpLink {
  /** The id of the element to jump to. */
  target: string;
  label: string;
  count?: number;
}

/**
 * Links to each country's trails, then to the sections below them. The list
 * is long enough on a phone (some ten screens) that My trails, at the end of
 * it, is otherwise a long scroll on every visit.
 */
export function jumpLinks<T>(groups: readonly TrailGroupCountry<T>[], sections: readonly JumpLink[]): JumpLink[] {
  return [...groups.map(g => ({ target: groupId('curated', g.code), label: g.name, count: g.count })), ...sections];
}

export const MY_TRAILS_LINK: JumpLink = { target: 'my-trails-section', label: 'My trails' };

export function renderJumpLinks(links: readonly JumpLink[]): string {
  return links
    .map(l => {
      const count = l.count ? ` <span class="group-count">${l.count}</span>` : '';
      return `<a href="#${escapeHtml(l.target)}">${escapeHtml(l.label)}${count}</a>`;
    })
    .join('');
}

/**
 * Country → state groups as collapsible sections. `collapsed` holds the keys
 * (`groupKey`) the reader has closed, so a re-render keeps them closed.
 */
export function renderGroups<T>(
  groups: readonly TrailGroupCountry<T>[],
  card: (trail: T) => string,
  tier: string,
  collapsed: ReadonlySet<string> = new Set()
): string {
  return groups
    .map(country => {
      const key = groupKey(tier, country.code);
      const showStateHeadings = country.states.some(s => s.code !== null);
      const states = country.states
        .map(state => {
          const heading =
            showStateHeadings && state.name
              ? `<h3 class="state-heading">${escapeHtml(state.name)}</h3>`
              : showStateHeadings
                ? `<h3 class="state-heading">Elsewhere in ${escapeHtml(country.name)}</h3>`
                : '';
          return `${heading}<div class="trail-grid list-grid">${state.trails.map(card).join('')}</div>`;
        })
        .join('');
      return `
      <details class="country-group" id="${escapeHtml(groupId(tier, country.code))}" data-group="${escapeHtml(key)}"${collapsed.has(key) ? '' : ' open'}>
        <summary><span class="country-heading">${escapeHtml(country.name)}</span> <span class="group-count">${country.count}</span></summary>
        <div class="country-body">${states}</div>
      </details>`;
    })
    .join('');
}

export function renderFilterBar(state: ListFilterState): string {
  const chips = LENGTH_BANDS.map(band => {
    const on = state.bands.includes(band.id);
    return `<button type="button" class="filter-chip" data-band="${escapeHtml(band.id)}" aria-pressed="${on}">${escapeHtml(band.label)}</button>`;
  }).join('');
  const options = SORTS.map(
    s => `<option value="${escapeHtml(s.id)}"${s.id === state.sort ? ' selected' : ''}>${escapeHtml(s.label)}</option>`
  ).join('');
  return `
    <div class="filter-search">
      <label class="visually-hidden" for="trail-search">Search trails</label>
      <input type="search" id="trail-search" placeholder="Search by name, region or country" autocomplete="off" value="${escapeHtml(state.query)}">
    </div>
    <div class="filter-row">
      <div class="filter-chips" role="group" aria-label="Length">${chips}</div>
      <label class="filter-sort">Sort
        <select id="trail-sort">${options}</select>
      </label>
    </div>`;
}
