/**
 * The `<head>` lines search engines and link previews read — description,
 * canonical address, Open Graph and Twitter card. Added at build time by the
 * `page-meta` plugin in `vite.config.ts`, so the page templates carry none of it.
 * Also the site's `sitemap.xml`, which `public/robots.txt` points to.
 *
 * Trail pages are described from the trail index (name, length, region).
 * A page not listed here (the admin tools, the pages for an import that exists
 * only in one browser) gets nothing. A page whose content depends on its query
 * string (`shared-plan.html`, `community-route.html`) gets a general preview
 * and no address, since the bare page is not what was linked.
 *
 * Free of `fs` and of DOM globals: the Vite config imports it.
 */

import { TERMS_URL } from '../lib/contribution-licence';
import { lengthText, placeText, type CuratedTrailEntry } from './landing-cards';
import { escapeHtml } from './web-utils';

/** `https://tracknotes.info`, from the one place that names it. */
export const SITE_ORIGIN = new URL(TERMS_URL).origin;

interface PageMeta {
  description: string;
  /** Path of the canonical address, or null for a page with none. */
  path: string | null;
}

const PAGES: Record<string, PageMeta> = {
  'index.html': {
    description:
      'Maps, elevation profiles, waypoints and trip planning for long-distance hiking trails in Australia, New Zealand, Japan, Nepal and the United States.',
    path: '/',
  },
  'upload.html': {
    description:
      'Turn your own GPX track into a full trail page: map, elevation profile, waypoints and trip planner. The file stays in your browser unless you share it.',
    path: '/upload.html',
  },
  'how-import-works.html': {
    description: 'What Tracknotes does with a GPX file you import, and how to prepare one that works well.',
    path: '/how-import-works.html',
  },
  'community-route.html': { description: 'A hiking route shared by the Tracknotes community.', path: null },
  'shared-plan.html': {
    description: 'A hiking plan shared from Tracknotes: days, camps and resupply stops.',
    path: null,
  },
};

const TRAIL_PAGES: Record<string, (about: string) => string> = {
  'index.html': about => `${about}. Map, elevation profile, waypoints and downloadable datasheet.`,
  'plan.html': about => `Plan a hike of the ${about}: days, camps, water and resupply.`,
  'climate.html': about => `Temperature and rainfall by month along the ${about}.`,
  'resupply.html': about => `Plan resupply on the ${about}: towns, shops and food carries.`,
};

/**
 * What is known of a page, by its path under `src/web/` (`trails/aawt/plan.html`),
 * or null for one that should carry no metadata.
 */
export function pageMeta(page: string, trails: readonly CuratedTrailEntry[]): PageMeta | null {
  if (Object.prototype.hasOwnProperty.call(PAGES, page)) return PAGES[page];
  const match = /^trails\/([^/]+)\/([^/]+)$/.exec(page);
  if (!match) return null;
  const [, id, file] = match;
  const trail = trails.find(t => t.id === id);
  if (!trail || !Object.prototype.hasOwnProperty.call(TRAIL_PAGES, file)) return null;
  const place = trail.region || placeText(trail.country, trail.states, true);
  const about = `${trail.name} (${lengthText(trail.lengthKm)}${place ? `, ${place}` : ''})`;
  return {
    description: TRAIL_PAGES[file](about),
    path: `/trails/${encodeURIComponent(id)}/${file === 'index.html' ? '' : file}`,
  };
}

/** Add the page's metadata after its `<title>`; unlisted pages are unchanged. */
export function inlinePageMeta(pageHtml: string, page: string, trails: readonly CuratedTrailEntry[]): string {
  const meta = pageMeta(page, trails);
  const title = /<title>([\s\S]*?)<\/title>/.exec(pageHtml);
  if (!meta || !title) return pageHtml;
  const description = escapeHtml(meta.description);
  const url = meta.path === null ? null : escapeHtml(SITE_ORIGIN + meta.path);
  const lines = [
    // community-route.html writes its own description.
    /<meta name="description"/.test(pageHtml) ? '' : `<meta name="description" content="${description}">`,
    url ? `<link rel="canonical" href="${url}">` : '',
    '<meta property="og:site_name" content="Tracknotes">',
    '<meta property="og:type" content="website">',
    // The title is already HTML: only a quote could end the attribute.
    `<meta property="og:title" content="${title[1].trim().replace(/"/g, '&quot;')}">`,
    `<meta property="og:description" content="${description}">`,
    url ? `<meta property="og:url" content="${url}">` : '',
    // Previews need an absolute address.
    `<meta property="og:image" content="${SITE_ORIGIN}/apple-touch-icon.png">`,
    '<meta name="twitter:card" content="summary">',
  ].filter(line => line !== '');
  return pageHtml.replace(title[0], () => [title[0], ...lines].join('\n  '));
}

/** `sitemap.xml`: the site's own pages, the policies and every trail page. */
export function sitemapXml(trails: readonly CuratedTrailEntry[]): string {
  const paths = [
    ...Object.values(PAGES).flatMap(p => (p.path === null ? [] : [p.path])),
    '/terms.html',
    '/privacy.html',
    ...trails.map(t => `/trails/${encodeURIComponent(t.id)}/`),
  ];
  const urls = paths.map(p => `  <url><loc>${escapeHtml(SITE_ORIGIN + p)}</loc></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
