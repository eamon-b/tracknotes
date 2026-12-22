/**
 * Puts the filter bar and the curated trail list into `index.html` at build
 * time (the `landing-static` plugin in `vite.config.ts`), from the same
 * functions `index.ts` draws them with. The list is then in the first response:
 * on screen before the script and `index.json` arrive, still there when
 * `index.json` cannot be read, and readable without JavaScript.
 *
 * `index.ts` takes over from the static markup: it leaves the list alone while
 * what it would draw is the same.
 *
 * Free of `fs` and of DOM globals: the Vite config imports it.
 */

import { groupTrails } from '../lib/trail-regions';
import {
  DEFAULT_FILTER,
  renderCuratedCard,
  renderFilterBar,
  renderGroups,
  type CuratedTrailEntry,
} from './landing-cards';

export const FILTER_MARKER = '<!-- @landing-filter -->';
export const TRAILS_MARKER = /<!-- @landing-trails -->[\s\S]*?<!-- @\/landing-trails -->/;

/**
 * Fill the page's markers. With no trails (the data is not built yet, in dev)
 * the list keeps its "Loading trails..." line.
 */
export function inlineLandingStatic(pageHtml: string, trails: readonly CuratedTrailEntry[]): string {
  const page = pageHtml.replace(FILTER_MARKER, () => renderFilterBar(DEFAULT_FILTER));
  if (trails.length === 0) return page;
  const groups = groupTrails(trails, DEFAULT_FILTER.sort);
  return page.replace(TRAILS_MARKER, () => renderGroups(groups, t => renderCuratedCard(t), 'curated'));
}
