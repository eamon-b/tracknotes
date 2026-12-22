/**
 * The landing page (index.html): every trail the site knows, in three tiers
 * and a map, under one filter bar.
 *
 * 1. Curated trails (`data/generated/index.json`), with a Featured row for any
 *    marked `featured`, then grouped Country → State by `@lib/trail-regions`.
 * 2. Community routes, from the API when this build has one
 *    (`VITE_API_BASE_URL`), grouped the same way with a Verified/Unverified
 *    badge. Hidden entirely when there is no API.
 * 3. My trails: imports kept in this browser's IndexedDB, and — when this
 *    build has an API and the browser is linked to the phone's identity —
 *    "Shared by me": the reader's own community routes, hidden ones included
 *    (with why), since a hidden route is in no public list and its page is
 *    otherwise reachable only from the one-time link after sharing.
 * 4. On the map (only when this build has an API, like the Community tier):
 *    a marker at the start of every curated trail and community route the
 *    filter keeps, linking to its page. Leaflet loads only when the map
 *    nears the viewport (`landing-map.ts`).
 *
 * The search and length bands apply to all four, the sort to the lists.
 * Empty groups and tiers disappear; when nothing matches at all the page says so. The filter
 * is remembered per browser in `localStorage` (a convenience: the page works
 * the same when storage is unavailable).
 *
 * Rendering is pure (`render*` functions return HTML strings, tested in
 * index.test.ts); `initLandingPage` wires it to the DOM. Every string that
 * reaches `innerHTML` goes through `escapeHtml` — community and imported
 * names are user-supplied.
 */

import type { CommunityRouteDetail, CommunityRouteSummary } from '@lib/community-types';
import {
  LENGTH_BANDS,
  groupTrails,
  matchesFilter,
  sortTrails,
  type GroupableTrail,
  type LengthBand,
  type TrailSort,
} from '@lib/trail-regions';
import { ApiError, getApiBase } from './api/client';
import { communityRouteHref, listCommunityRoutes, listMyCommunityRoutes } from './api/community';
import { clearSession, loadSession, type WebSession } from './api/session';
import {
  UNVERIFIED_EXPLANATION,
  VERIFIED_EXPLANATION,
  hiddenReasonText,
  multilineHtml,
  placeLabel,
  statusBadgeHtml,
} from './community-labels';
import {
  DEFAULT_FILTER,
  MY_TRAILS_LINK,
  SORTS,
  jumpLinks,
  renderJumpLinks,
  lengthText,
  placeText,
  renderCuratedCard,
  renderFilterBar,
  renderGroups,
  type CuratedTrailEntry,
  type ListFilterState,
} from './landing-cards';
import { landingMapPoints, mountLandingMap, type LandingMapHandle } from './landing-map';
import { isIndexedDbAvailable, listTrailSummaries, type ImportedTrailSummary } from './imported-trails-db';
import { matchesSearch, placeSearchText } from './trail-search';
import { escapeHtml, formatKm } from './web-utils';

export { lengthText, placeText, type CuratedTrailEntry, type ListFilterState } from './landing-cards';

export const FILTER_STORAGE_KEY = 'tracknotes-list-filter';

// ---------------------------------------------------------------------------
// Filter state
// ---------------------------------------------------------------------------

/** Read a stored filter back, dropping anything unusable. Never throws. */
export function parseFilterState(raw: string | null | undefined): ListFilterState {
  if (!raw) return { ...DEFAULT_FILTER, bands: [] };
  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof ListFilterState, unknown>>;
    const query = typeof parsed.query === 'string' ? parsed.query.slice(0, 200) : '';
    const bandIds = new Set<string>(LENGTH_BANDS.map(b => b.id));
    const bands = Array.isArray(parsed.bands)
      ? LENGTH_BANDS.map(b => b.id).filter(id => (parsed.bands as unknown[]).includes(id) && bandIds.has(id))
      : [];
    const sort = SORTS.some(s => s.id === parsed.sort) ? (parsed.sort as TrailSort) : 'name';
    return { query, bands, sort };
  } catch {
    return { ...DEFAULT_FILTER, bands: [] };
  }
}

export function loadFilterState(storage: Pick<Storage, 'getItem'> | null): ListFilterState {
  try {
    return parseFilterState(storage?.getItem(FILTER_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_FILTER, bands: [] };
  }
}

export function saveFilterState(storage: Pick<Storage, 'setItem'> | null, state: ListFilterState): void {
  try {
    storage?.setItem(FILTER_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage disabled or full: the filter just is not remembered.
  }
}

export function isFilterActive(state: ListFilterState): boolean {
  return state.query.trim() !== '' || state.bands.length > 0;
}

/** The search box and the length bands together; `text` is what the search reads. */
function keeps(trail: GroupableTrail, state: ListFilterState, text: string): boolean {
  return matchesFilter(trail, { bands: state.bands }) && matchesSearch(state.query, text);
}

// ---------------------------------------------------------------------------
// Shapes the grouping works on
// ---------------------------------------------------------------------------

interface CommunityItem extends GroupableTrail {
  route: CommunityRouteSummary;
}

interface ImportedItem extends GroupableTrail {
  summary: ImportedTrailSummary;
}

export function filterCurated(trails: readonly CuratedTrailEntry[], state: ListFilterState): CuratedTrailEntry[] {
  return trails.filter(t =>
    keeps(t, state, `${t.name} ${t.shortName ?? ''} ${t.region ?? ''} ${placeSearchText(t.country, t.states)}`)
  );
}

export function filterCommunity(routes: readonly CommunityRouteSummary[], state: ListFilterState): CommunityItem[] {
  return routes
    .map(route => ({
      name: route.name,
      lengthKm: route.lengthKm,
      country: route.country,
      states: route.state ? [route.state] : [],
      route,
    }))
    .filter(item =>
      keeps(item, state, `${item.name} ${item.route.submittedBy ?? ''} ${placeSearchText(item.country, item.states)}`)
    );
}

/** The reader's own routes the filter keeps, in the page's sort order. */
export function filterMyRoutes(
  routes: readonly CommunityRouteDetail[],
  state: ListFilterState
): CommunityRouteDetail[] {
  const items = routes
    .map(route => ({
      name: route.name,
      lengthKm: route.lengthKm,
      country: route.country,
      states: route.state ? [route.state] : [],
      route,
    }))
    .filter(item => keeps(item, state, `${item.name} ${placeSearchText(item.country, item.states)}`));
  return sortTrails(items, state.sort).map(item => item.route);
}

export function filterImported(summaries: readonly ImportedTrailSummary[], state: ListFilterState): ImportedItem[] {
  const items = summaries
    .map(summary => ({ name: summary.name, lengthKm: summary.lengthKm, summary }))
    // An import has no country: search its name only, not the "Other" label.
    .filter(item => keeps(item, state, item.name));
  return sortTrails(items, state.sort);
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

export function renderCommunityCard(route: CommunityRouteSummary): string {
  // The public list holds only live routes; anything else reads as unverified.
  const verified = route.status === 'verified';
  const badge = verified
    ? { label: 'Verified', title: VERIFIED_EXPLANATION }
    : { label: 'Unverified', title: UNVERIFIED_EXPLANATION };
  const place = placeText(route.country, route.state ? [route.state] : []);
  const statusClass = verified ? 'verified' : 'unverified';
  return `
    <a href="./${escapeHtml(communityRouteHref(route.id))}" class="trail-card list-card">
      <span class="list-card-title">${escapeHtml(route.name)}<span class="list-badge list-badge-${statusClass}" title="${escapeHtml(badge.title)}">${escapeHtml(badge.label)}</span></span>
      <span class="trail-meta">
        <span class="trail-length">${escapeHtml(lengthText(route.lengthKm))}</span>
        ${place ? `<span class="trail-place">${escapeHtml(place)}</span>` : ''}
        ${route.submittedBy ? `<span class="trail-by">by ${escapeHtml(route.submittedBy)}</span>` : ''}
      </span>
    </a>`;
}

/**
 * One of the reader's own community routes: its status badge, and for a
 * hidden one why it was hidden and what the review said, so the owner can
 * decide whether to edit it or ask for it back.
 */
export function renderMyRouteCard(route: CommunityRouteDetail): string {
  const place = placeLabel(route.country, route.state ? [route.state] : []);
  const reason = hiddenReasonText(route);
  const summary =
    route.status === 'hidden' && typeof route.review?.summary === 'string' ? route.review.summary.trim() : '';
  const hiddenLines =
    route.status === 'hidden'
      ? `${reason ? `<span class="my-route-reason">${escapeHtml(reason)}</span>` : ''}${
          summary ? `<span class="my-route-review">${multilineHtml(summary)}</span>` : ''
        }`
      : '';
  return `
    <a href="./${escapeHtml(communityRouteHref(route.id))}" class="trail-card list-card my-route-card">
      <span class="list-card-title">${escapeHtml(route.name)}${statusBadgeHtml(route.status)}</span>
      <span class="trail-meta">
        <span class="trail-length">${escapeHtml(lengthText(route.lengthKm))}</span>
        ${place ? `<span class="trail-place">${escapeHtml(place)}</span>` : ''}
      </span>${hiddenLines}
    </a>`;
}

export function renderMyRoutes(
  routes: readonly CommunityRouteDetail[],
  state: ListFilterState
): { html: string; count: number } {
  const matched = filterMyRoutes(routes, state);
  return { html: matched.map(renderMyRouteCard).join(''), count: matched.length };
}

export function renderImportedCard(trail: ImportedTrailSummary): string {
  return `
    <a href="./my-trail.html?id=${encodeURIComponent(trail.id)}" class="trail-card list-card">
      <span class="list-card-title">${escapeHtml(trail.name)}<span class="imported-badge">Imported</span></span>
      <span class="trail-meta">
        <span class="trail-length">${escapeHtml(formatKm(trail.lengthKm))} km</span>
        <span class="trail-added">Added ${escapeHtml(new Date(trail.createdAt).toLocaleDateString())}</span>
      </span>
    </a>`;
}

export function renderFeatured(trails: readonly CuratedTrailEntry[], state: ListFilterState): string {
  const featured = sortTrails(
    filterCurated(
      trails.filter(t => t.featured === true),
      state
    ),
    state.sort
  );
  return featured.map(t => renderCuratedCard(t, true)).join('');
}

export function renderCurated(
  trails: readonly CuratedTrailEntry[],
  state: ListFilterState,
  collapsed?: ReadonlySet<string>
): { html: string; count: number } {
  const matched = filterCurated(trails, state);
  return {
    html: renderGroups(groupTrails(matched, state.sort), t => renderCuratedCard(t), 'curated', collapsed),
    count: matched.length,
  };
}

export function renderCommunity(
  routes: readonly CommunityRouteSummary[],
  state: ListFilterState,
  collapsed?: ReadonlySet<string>
): { html: string; count: number } {
  const matched = filterCommunity(routes, state);
  return {
    html: renderGroups(
      groupTrails(matched, state.sort),
      item => renderCommunityCard(item.route),
      'community',
      collapsed
    ),
    count: matched.length,
  };
}

export function renderImported(
  summaries: readonly ImportedTrailSummary[],
  state: ListFilterState
): { html: string; count: number } {
  const matched = filterImported(summaries, state);
  return { html: matched.map(item => renderImportedCard(item.summary)).join(''), count: matched.length };
}

// ---------------------------------------------------------------------------
// DOM wiring
// ---------------------------------------------------------------------------

type Load<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error' };

export interface LandingDeps {
  /** Given a signal that aborts at `curatedTimeoutMs`. */
  fetchCurated?: (signal: AbortSignal) => Promise<CuratedTrailEntry[]>;
  /** Given a signal that aborts at `communityTimeoutMs`. */
  fetchCommunity?: (signal: AbortSignal) => Promise<CommunityRouteSummary[] | null>;
  fetchImported?: () => Promise<ImportedTrailSummary[]>;
  /**
   * The reader's own community routes, given a signal that aborts at
   * `communityTimeoutMs`; null when the block is not shown (no API, or this
   * browser is not linked). A 401 `ApiError` means the link was revoked.
   */
  fetchMyRoutes?: (signal: AbortSignal) => Promise<CommunityRouteDetail[] | null>;
  /**
   * Draws the link form into `container` after a 401; `onLinked` refetches.
   * Default: `link-browser.ts`, loaded only when it is needed.
   */
  renderLinkForm?: (container: HTMLElement, intro: string, onLinked: (session: WebSession) => void) => void;
  /**
   * Attaches the map overview to its container. Default: `mountLandingMap`,
   * which loads Leaflet once the container nears the viewport.
   */
  mountMap?: (container: HTMLElement) => LandingMapHandle;
  storage?: Storage | null;
  /** How long the community list may take before the tier gives up. */
  communityTimeoutMs?: number;
  /** How long the trail index may take before the page says so and offers a retry. */
  curatedTimeoutMs?: number;
}

/**
 * The trail index's deadline. Longer than the community list's: it is the
 * page's main content, so a slow connection gets time to finish.
 */
export const CURATED_TIMEOUT_MS = 20_000;

/** The community list's deadline: past it the tier shows its error note. */
export const COMMUNITY_TIMEOUT_MS = 10_000;

/**
 * `load(signal)`, rejected once `ms` have passed. The signal aborts the
 * request itself; the race makes sure the page stops waiting even for a
 * loader that ignores it, so "No trails match" is never held back by a
 * stalled API.
 */
export function withDeadline<T>(load: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`Timed out after ${ms} ms`));
    }, ms);
  });
  return Promise.race([load(controller.signal), deadline]).finally(() => clearTimeout(timer));
}

async function fetchCuratedDefault(signal: AbortSignal): Promise<CuratedTrailEntry[]> {
  const response = await fetch('./data/generated/index.json', { signal });
  if (!response.ok) throw new Error('Trail index not found');
  const data: unknown = await response.json();
  return Array.isArray(data) ? (data as CuratedTrailEntry[]) : [];
}

async function fetchImportedDefault(): Promise<ImportedTrailSummary[]> {
  if (!isIndexedDbAvailable()) return [];
  try {
    return await listTrailSummaries();
  } catch {
    // Storage locked down: show the empty state.
    return [];
  }
}

/**
 * The default "Shared by me" source: null unless this build has an API and
 * the browser holds a linked session. A 401 forgets the revoked token before
 * it is reported, as every other page does.
 */
function myRoutesFetcher(session: () => WebSession | null) {
  return async (signal: AbortSignal): Promise<CommunityRouteDetail[] | null> => {
    if (!getApiBase()) return null;
    const current = session();
    if (!current) return null;
    try {
      return await listMyCommunityRoutes(current, { signal });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) clearSession();
      throw err;
    }
  };
}

async function renderLinkFormLazily(
  container: HTMLElement,
  intro: string,
  onLinked: (session: WebSession) => void
): Promise<void> {
  const { renderLinkForm } = await import('./link-browser');
  renderLinkForm(container, intro, onLinked);
}

function localStorageOrNull(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

const LOADING_HTML = '<p class="loading">Loading trails...</p>';

function byId<T extends HTMLElement>(doc: Document, id: string): T | null {
  return doc.getElementById(id) as T | null;
}

function setHidden(el: HTMLElement | null, hidden: boolean): void {
  if (!el) return;
  if (hidden) el.setAttribute('hidden', '');
  else el.removeAttribute('hidden');
}

/** Boot the landing page against `doc`. Resolves once every tier has loaded. */
export async function initLandingPage(doc: Document = document, deps: LandingDeps = {}): Promise<void> {
  const storage = deps.storage === undefined ? localStorageOrNull() : deps.storage;
  let state = loadFilterState(storage);
  const collapsed = new Set<string>();

  let curated: Load<CuratedTrailEntry[]> = { status: 'loading' };
  // null data = no API configured: the tier is not shown at all.
  let community: Load<CommunityRouteSummary[] | null> = { status: 'loading' };
  let imported: Load<ImportedTrailSummary[]> = { status: 'loading' };
  // null data = not shown (no API or not linked); 'unlinked' = a 401.
  let myRoutes: Load<CommunityRouteDetail[] | null> | { status: 'unlinked' } = { status: 'loading' };

  const filterBar = byId(doc, 'trail-filter');
  // The built page already has the bar with nothing set (landing-static.ts).
  // Text typed into it before this script ran wins over the remembered filter.
  const typed = byId<HTMLInputElement>(doc, 'trail-search')?.value ?? '';
  if (typed !== '') state = { ...state, query: typed };
  const barIsCurrent = !!byId(doc, 'trail-search') && state.bands.length === 0 && state.sort === DEFAULT_FILTER.sort;
  if (filterBar && !(barIsCurrent && state.query === typed)) filterBar.innerHTML = renderFilterBar(state);

  // The curated list as built into the page, or null in a page without one.
  const builtList = byId(doc, 'trail-list');
  const builtHtml = builtList?.querySelector('.trail-card') ? builtList.innerHTML.trim() : null;
  let shownCurated = builtHtml;
  /** Draw the curated list, unless it is what is already on screen. */
  const showCurated = (html: string) => {
    const list = byId(doc, 'trail-list');
    if (!list) return;
    const template = doc.createElement('template');
    template.innerHTML = html;
    const next = template.innerHTML.trim();
    if (next === shownCurated) return;
    shownCurated = next;
    list.innerHTML = next;
  };

  let shownJump = byId(doc, 'jump-links')?.innerHTML ?? '';

  const mountMap = deps.mountMap ?? ((container: HTMLElement) => mountLandingMap(container));
  let mapHandle: LandingMapHandle | null = null;

  const render = () => {
    const active = isFilterActive(state);
    let total = 0;
    let settled = true;

    // Featured
    const featuredSection = byId(doc, 'featured-section');
    const featuredList = byId(doc, 'featured-list');
    const featuredHtml = curated.status === 'ready' ? renderFeatured(curated.data, state) : '';
    if (featuredList) featuredList.innerHTML = featuredHtml;
    setHidden(featuredSection, featuredHtml === '');

    // Curated
    const curatedSection = byId(doc, 'curated-section');
    const noTrails = byId(doc, 'no-trails');
    const curatedError = byId(doc, 'curated-error');
    setHidden(curatedError, curated.status !== 'error');
    if (curated.status === 'loading') {
      settled = false;
      showCurated(active || builtHtml === null ? LOADING_HTML : builtHtml);
      setHidden(noTrails, true);
      setHidden(curatedSection, false);
    } else if (curated.status === 'error') {
      // Not settled: "No trails match" would be untrue of a list never read.
      settled = false;
      const listed = !active && builtHtml !== null;
      showCurated(listed ? builtHtml : '');
      const text = byId(doc, 'curated-error-text');
      if (text) {
        text.textContent = listed
          ? 'Search and sorting could not be loaded. Check your connection.'
          : 'The trail list could not be loaded. Check your connection.';
      }
      setHidden(noTrails, true);
      setHidden(curatedSection, false);
    } else if (curated.data.length === 0) {
      showCurated('');
      setHidden(noTrails, false);
      setHidden(curatedSection, active);
    } else {
      const { html, count } = renderCurated(curated.data, state, collapsed);
      total += count;
      showCurated(html);
      setHidden(noTrails, true);
      setHidden(curatedSection, count === 0);
    }

    // Community
    const communitySection = byId(doc, 'community-section');
    const communityList = byId(doc, 'community-list');
    const communityNote = byId(doc, 'community-note');
    if (community.status === 'loading') {
      settled = false;
      setHidden(communitySection, true);
    } else if (community.status === 'error') {
      if (communityList) communityList.innerHTML = '';
      if (communityNote) communityNote.textContent = 'Community routes could not be loaded.';
      setHidden(communityNote, false);
      setHidden(communitySection, false);
    } else if (community.data === null) {
      setHidden(communitySection, true);
    } else {
      const { html, count } = renderCommunity(community.data, state, collapsed);
      total += count;
      if (communityList) communityList.innerHTML = html;
      const none = community.data.length === 0;
      if (communityNote) communityNote.textContent = none ? 'No community routes yet.' : '';
      setHidden(communityNote, !none);
      setHidden(communitySection, count === 0 && (active || !none));
    }

    // Shared by me (inside My trails). Its failures stay inside the block.
    const sharedBlock = byId(doc, 'my-community');
    const sharedList = byId(doc, 'my-community-list');
    const sharedNote = byId(doc, 'my-community-note');
    const sharedLink = byId(doc, 'my-community-link');
    let sharedShown = false;
    let sharedCount = 0;
    if (myRoutes.status === 'loading') {
      settled = false;
    } else if (myRoutes.status === 'ready' && myRoutes.data !== null) {
      const { html, count } = renderMyRoutes(myRoutes.data, state);
      sharedCount = count;
      if (sharedList) sharedList.innerHTML = html;
      sharedShown = count > 0;
      setHidden(sharedList, false);
      setHidden(sharedNote, true);
      setHidden(sharedLink, true);
    } else if (myRoutes.status === 'error' || myRoutes.status === 'unlinked') {
      if (sharedList) sharedList.innerHTML = '';
      setHidden(sharedList, true);
      if (sharedNote) {
        sharedNote.textContent =
          myRoutes.status === 'unlinked'
            ? 'This browser is no longer linked to your Tracknotes app, so the routes you shared cannot be listed.'
            : 'Your shared routes could not be loaded.';
      }
      setHidden(sharedNote, false);
      setHidden(sharedLink, myRoutes.status !== 'unlinked');
      sharedShown = true;
    }
    total += sharedCount;
    setHidden(sharedBlock, !sharedShown);

    // My trails
    const mySection = byId(doc, 'my-trails-section');
    const myList = byId(doc, 'my-trail-list');
    const myEmpty = byId(doc, 'no-my-trails');
    if (imported.status === 'loading') {
      settled = false;
    } else {
      const data = imported.status === 'ready' ? imported.data : [];
      const { html, count } = renderImported(data, state);
      total += count;
      if (myList) myList.innerHTML = html;
      setHidden(myList, count === 0);
      setHidden(myEmpty, data.length > 0);
      // With a filter on, a tier with nothing to show steps aside; without
      // one, the empty state's "Import a GPX" invitation stays.
      setHidden(mySection, active && count === 0 && !sharedShown);
    }

    // Map overview: only with an API (the Community tier's rule: a list that
    // failed still means there is one), once the curated list has settled so
    // the map fits its bounds once rather than twice.
    const mapSection = byId(doc, 'map-section');
    const mapContainer = byId(doc, 'landing-map');
    const apiOn = community.status === 'error' || (community.status === 'ready' && community.data !== null);
    if (apiOn && curated.status !== 'loading' && mapContainer) {
      const points = landingMapPoints(
        curated.status === 'ready' ? filterCurated(curated.data, state) : [],
        community.status === 'ready' && community.data ? filterCommunity(community.data, state).map(i => i.route) : []
      );
      setHidden(mapSection, points.length === 0);
      // Drawn only while visible, so Leaflet never measures a hidden box.
      if (points.length > 0) {
        mapHandle ??= mountMap(mapContainer);
        mapHandle.update(points);
      }
    } else {
      setHidden(mapSection, true);
    }

    // Jump links: only over the whole list (a filtered one is short). Until the
    // index is read, the ones built into the page stand.
    const jump = byId(doc, 'jump-links');
    setHidden(jump, active);
    if (jump && !active && curated.status === 'ready') {
      const shown = (id: string) => byId(doc, id)?.hidden === false;
      const importedCount = imported.status === 'ready' ? imported.data.length : 0;
      const html = renderJumpLinks(
        jumpLinks(groupTrails(curated.data), [
          ...(shown('community-section') ? [{ target: 'community-section', label: 'Community routes' }] : []),
          ...(shown('map-section') ? [{ target: 'map-section', label: 'Map' }] : []),
          { ...MY_TRAILS_LINK, count: importedCount },
        ])
      );
      if (html !== shownJump) jump.innerHTML = shownJump = html;
    }

    const noMatch = byId(doc, 'no-match');
    setHidden(noMatch, !(settled && active && total === 0));

    // "Showing 3 of 59 trails". The reader's own shared routes are left out:
    // the public ones among them are already counted in the community list.
    const known =
      (curated.status === 'ready' ? curated.data.length : 0) +
      (community.status === 'ready' ? (community.data?.length ?? 0) : 0) +
      (imported.status === 'ready' ? imported.data.length : 0);
    const countText = active && known > 0 ? `Showing ${total - sharedCount} of ${known} trails` : '';
    const countEl = byId(doc, 'filter-count');
    // Rewritten only when it changes, or a screen reader repeats it.
    if (countEl && countEl.textContent !== countText) countEl.textContent = countText;
    setHidden(byId(doc, 'filter-clear'), !active);
  };

  const update = (next: ListFilterState) => {
    state = next;
    saveFilterState(storage, state);
    render();
  };

  filterBar?.addEventListener('input', event => {
    const target = event.target as HTMLElement;
    if (target.id === 'trail-search') update({ ...state, query: (target as HTMLInputElement).value });
  });
  filterBar?.addEventListener('change', event => {
    const target = event.target as HTMLElement;
    if (target.id === 'trail-sort') update({ ...state, sort: (target as HTMLSelectElement).value as TrailSort });
  });
  filterBar?.addEventListener('click', event => {
    const chip = (event.target as HTMLElement).closest<HTMLElement>('[data-band]');
    if (!chip) return;
    const band = chip.dataset.band as LengthBand;
    const bands = state.bands.includes(band) ? state.bands.filter(b => b !== band) : [...state.bands, band];
    chip.setAttribute('aria-pressed', String(bands.includes(band)));
    update({ ...state, bands: LENGTH_BANDS.map(b => b.id).filter(id => bands.includes(id)) });
  });

  const clearFilter = () => {
    const next = { ...DEFAULT_FILTER, bands: [], sort: state.sort };
    if (filterBar) filterBar.innerHTML = renderFilterBar(next);
    update(next);
    // The button just pressed is now hidden: hand focus to the filter bar
    // rather than lose it (not to the search box, which would open a phone's
    // keyboard).
    if (filterBar) {
      filterBar.tabIndex = -1;
      filterBar.focus({ preventScroll: true });
    }
  };
  byId(doc, 'clear-filter')?.addEventListener('click', clearFilter);
  byId(doc, 'filter-clear')?.addEventListener('click', clearFilter);

  // A country the reader closed opens again when they jump to it.
  byId(doc, 'jump-links')?.addEventListener('click', event => {
    const link = (event.target as HTMLElement).closest('a');
    const target = link && byId(doc, link.hash.slice(1));
    if (target instanceof HTMLDetailsElement) target.open = true;
  });

  // `toggle` does not bubble: listen in the capture phase to remember which
  // countries the reader closed, so typing in the search keeps them closed.
  doc.addEventListener(
    'toggle',
    event => {
      const el = event.target;
      if (!(el instanceof HTMLDetailsElement)) return;
      const key = el.dataset.group;
      if (!key) return;
      if (el.open) collapsed.delete(key);
      else collapsed.add(key);
    },
    true
  );

  render();

  const fetchCurated = deps.fetchCurated ?? fetchCuratedDefault;
  const fetchCommunity = deps.fetchCommunity ?? ((signal: AbortSignal) => listCommunityRoutes({}, { signal }));
  const communityTimeoutMs = deps.communityTimeoutMs ?? COMMUNITY_TIMEOUT_MS;
  const fetchImported = deps.fetchImported ?? fetchImportedDefault;
  // The session the link form hands back, if the reader re-links here; never
  // re-read from a storage that may refuse to keep it.
  let linked: WebSession | null = null;
  const fetchMyRoutes = deps.fetchMyRoutes ?? myRoutesFetcher(() => linked ?? loadSession());
  const drawLinkForm = deps.renderLinkForm ?? ((c, intro, onLinked) => void renderLinkFormLazily(c, intro, onLinked));

  const loadMyRoutes = (): Promise<void> =>
    withDeadline(fetchMyRoutes, communityTimeoutMs)
      .then(
        data => (myRoutes = { status: 'ready', data }),
        (err: unknown) =>
          (myRoutes = err instanceof ApiError && err.status === 401 ? { status: 'unlinked' } : { status: 'error' })
      )
      .then(render, () => undefined);

  byId(doc, 'my-community-link-btn')?.addEventListener('click', () => {
    const box = byId(doc, 'my-community-link-form');
    if (!box) return;
    setHidden(box, false);
    drawLinkForm(
      box,
      'Link this browser to the Tracknotes app on your phone again to list the routes you shared.',
      session => {
        linked = session;
        box.innerHTML = '';
        setHidden(box, true);
        myRoutes = { status: 'loading' };
        render();
        void loadMyRoutes();
      }
    );
  });

  const loadCurated = (): Promise<void> =>
    withDeadline(fetchCurated, deps.curatedTimeoutMs ?? CURATED_TIMEOUT_MS)
      .then(
        data => (curated = { status: 'ready', data }),
        () => (curated = { status: 'error' })
      )
      .then(render);

  byId(doc, 'curated-retry')?.addEventListener('click', () => {
    curated = { status: 'loading' };
    render();
    void loadCurated();
  });

  await Promise.all([
    loadCurated(),
    withDeadline(fetchCommunity, communityTimeoutMs)
      .then(
        data => (community = { status: 'ready', data }),
        () => (community = { status: 'error' })
      )
      .then(render),
    fetchImported()
      .then(
        data => (imported = { status: 'ready', data }),
        () => (imported = { status: 'ready', data: [] })
      )
      .then(render),
    loadMyRoutes(),
  ]);
}

if (typeof document !== 'undefined' && document.getElementById('trail-filter')) {
  void initLandingPage();
}
