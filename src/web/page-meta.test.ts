import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';
import type { CuratedTrailEntry } from './landing-cards';
import { SITE_ORIGIN, inlinePageMeta, pageMeta, sitemapXml } from './page-meta';

const trails: CuratedTrailEntry[] = [
  {
    id: 'six_foot',
    name: 'Six "Foot" Track',
    shortName: 'Six',
    lengthKm: 44.5,
    region: 'Blue Mountains',
    country: 'AU',
  },
];

const head = (html: string) => new DOMParser().parseFromString(html, 'text/html').head;
const read = (page: string) => readFileSync(resolve(__dirname, page), 'utf-8');

describe('inlinePageMeta', () => {
  it('gives the landing page a description, its address and an absolute preview image', () => {
    const doc = head(inlinePageMeta(read('index.html'), 'index.html', trails));
    expect(doc.querySelector('meta[name="description"]')!.getAttribute('content')).toContain('hiking trails');
    expect(doc.querySelector('link[rel="canonical"]')!.getAttribute('href')).toBe('https://tracknotes.info/');
    expect(doc.querySelector('meta[property="og:title"]')!.getAttribute('content')).toBe(
      doc.querySelector('title')!.text
    );
    const image = doc.querySelector('meta[property="og:image"]')!.getAttribute('content')!;
    expect(image.startsWith(`${SITE_ORIGIN}/`)).toBe(true);
    readFileSync(resolve(__dirname, '../../public', image.slice(SITE_ORIGIN.length + 1))); // published
  });

  it('describes a trail page from the index, escaped', () => {
    const page = '<head><title>Six &quot;Foot&quot; Track - Tracknotes</title></head>';
    const doc = head(inlinePageMeta(page, 'trails/six_foot/index.html', trails));
    expect(doc.querySelector('meta[property="og:description"]')!.getAttribute('content')).toBe(
      'Six "Foot" Track (44.5 km, Blue Mountains). Map, elevation profile, waypoints and downloadable datasheet.'
    );
    expect(doc.querySelector('meta[property="og:title"]')!.getAttribute('content')).toBe(
      'Six "Foot" Track - Tracknotes'
    );
    expect(pageMeta('trails/six_foot/plan.html', trails)!.path).toBe('/trails/six_foot/plan.html');
  });

  it('gives a page that depends on its query string no address, and one description', () => {
    const doc = head(inlinePageMeta(read('community-route.html'), 'community-route.html', trails));
    expect(doc.querySelectorAll('meta[name="description"]')).toHaveLength(1);
    expect(doc.querySelector('link[rel="canonical"]')).toBeNull();
    expect(doc.querySelector('meta[property="og:url"]')).toBeNull();
  });

  it('leaves admin pages, private import pages and unknown trails alone', () => {
    for (const page of ['admin-moderation.html', 'my-trail.html', 'trails/nope/index.html']) {
      expect(inlinePageMeta('<title>x</title>', page, trails)).toBe('<title>x</title>');
    }
  });
});

describe('sitemapXml', () => {
  it('lists the public pages and every trail, and robots.txt points to it', () => {
    const doc = new DOMParser().parseFromString(sitemapXml(trails), 'text/xml');
    const urls = [...doc.querySelectorAll('loc')].map(l => l.textContent);
    expect(urls).toContain(`${SITE_ORIGIN}/`);
    expect(urls).toContain(`${SITE_ORIGIN}/trails/six_foot/`);
    expect(urls.some(u => /admin|my-|shared-plan|community-route/.test(u!))).toBe(false);
    const robots = readFileSync(resolve(__dirname, '../../public/robots.txt'), 'utf-8');
    expect(robots).toContain(`Sitemap: ${SITE_ORIGIN}/sitemap.xml`);
  });
});
