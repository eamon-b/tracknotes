import { defineConfig, type Plugin } from 'vite';
import { dirname, relative, resolve, sep } from 'path';
import { readdirSync, existsSync, statSync, readFileSync } from 'fs';
import { Marked, type Tokens } from 'marked';
import { IMPORTED_PLAN_FILLS, SHARED_PLAN_FILLS, inlinePlanShell } from './scripts/lib/plan-shell';
import { waypointEditorPlugin } from './scripts/lib/waypoint-editor/vite-plugin';
import type { CuratedTrailEntry } from './src/web/landing-cards';
import { inlineLandingStatic } from './src/web/landing-static';
import { inlinePageMeta, sitemapXml } from './src/web/page-meta';
import { inlineThemeHead } from './src/web/theme-head';

/** The built trail index, or [] before `npm run build:trails` has run. */
function readTrailIndex(): CuratedTrailEntry[] {
  const path = resolve(__dirname, 'public/data/generated/index.json');
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf-8')) as CuratedTrailEntry[]) : [];
}

// Dynamically find all trail page directories (index.html and climate.html)
function getTrailInputs(): Record<string, string> {
  const trailsDir = resolve(__dirname, 'src/web/trails');
  const inputs: Record<string, string> = {};

  if (!existsSync(trailsDir)) return inputs;

  const entries = readdirSync(trailsDir);
  for (const entry of entries) {
    const entryPath = resolve(trailsDir, entry);
    if (statSync(entryPath).isDirectory()) {
      // Add index.html if it exists
      const indexPath = resolve(entryPath, 'index.html');
      if (existsSync(indexPath)) {
        inputs[`trail-${entry}`] = indexPath;
      }
      // Add climate.html if it exists
      const climatePath = resolve(entryPath, 'climate.html');
      if (existsSync(climatePath)) {
        inputs[`trail-${entry}-climate`] = climatePath;
      }
      // Add plan.html if it exists
      const planPath = resolve(entryPath, 'plan.html');
      if (existsSync(planPath)) {
        inputs[`trail-${entry}-plan`] = planPath;
      }
      // Add resupply.html (the resupply planner) if it exists
      const resupplyPath = resolve(entryPath, 'resupply.html');
      if (existsSync(resupplyPath)) {
        inputs[`trail-${entry}-resupply`] = resupplyPath;
      }
    }
  }

  return inputs;
}

// Renders docs/gpx-import.md (the user-facing spec of the import pipeline)
// into how-import-works.html, replacing the <!--gpx-import-doc--> placeholder.
// The markdown stays the single source of truth; headings get GitHub-style
// ids so #anchors written against the doc keep working on the page.
function gpxImportDocPlugin(): Plugin {
  const render = () => {
    const md = readFileSync(resolve(__dirname, 'docs/gpx-import.md'), 'utf-8');
    const marked = new Marked({
      renderer: {
        heading({ tokens, depth, text }: Tokens.Heading) {
          const id = text
            .toLowerCase()
            .replace(/[^\w\s-]/g, '')
            .trim()
            .replace(/\s+/g, '-');
          return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
        },
      },
    });
    return marked.parse(md) as string;
  };

  return {
    name: 'gpx-import-doc',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        if (!ctx.filename.endsWith('how-import-works.html')) return html;
        return html.replace('<!--gpx-import-doc-->', render());
      },
    },
  };
}

// Inlines the shared planner markup (src/web/trails/plan-shell.html) into the
// two hand-written planner pages — my-plan.html (an imported GPX) and
// shared-plan.html (a read-only plan someone linked to) — where an
// `@plan-shell` marker comment holds its place. The bundled trail pages get
// the same file from build-trails.ts, so the header and the three panels exist
// in exactly one copy. Read per transform, not once: in dev, editing the shell
// should show up on reload.
function planShellPlugin(): Plugin {
  const shellPath = resolve(__dirname, 'src/web/trails/plan-shell.html');
  const pages: Array<[string, typeof IMPORTED_PLAN_FILLS]> = [
    ['my-plan.html', IMPORTED_PLAN_FILLS],
    ['shared-plan.html', SHARED_PLAN_FILLS],
  ];

  return {
    name: 'plan-shell',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        const page = pages.find(([name]) => ctx.filename.endsWith(name));
        if (!page) return html;
        return inlinePlanShell(html, readFileSync(shellPath, 'utf-8'), page[1]);
      },
    },
  };
}

// Puts the saved-theme pre-paint script and the theme.ts module into every
// page that carries a `<!-- @theme-head -->` marker line in its <head> (the
// hand-written top-level pages), from the one copy in src/web/theme-head.ts.
// The theme.ts path is worked out from the page's own location.
function themeHeadPlugin(): Plugin {
  const themeModule = resolve(__dirname, 'src/web/theme.ts');
  return {
    name: 'theme-head',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        const fromPage = relative(dirname(ctx.filename), themeModule).split(sep).join('/');
        return inlineThemeHead(html, fromPage.startsWith('.') ? fromPage : `./${fromPage}`);
      },
    },
  };
}

// Draws the landing page's filter bar and trail list into index.html, so they
// are on screen before any script runs. See src/web/landing-static.ts.
function landingStaticPlugin(): Plugin {
  const landing = resolve(__dirname, 'src/web/index.html');
  return {
    name: 'landing-static',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        return resolve(ctx.filename) === landing ? inlineLandingStatic(html, readTrailIndex()) : html;
      },
    },
  };
}

// Adds the description, canonical address and link-preview tags to each public
// page's <head>, and writes sitemap.xml. See src/web/page-meta.ts.
function pageMetaPlugin(): Plugin {
  const webRoot = resolve(__dirname, 'src/web');
  let trails: CuratedTrailEntry[] | null = null;
  return {
    name: 'page-meta',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        trails ??= readTrailIndex();
        return inlinePageMeta(html, relative(webRoot, ctx.filename).split(sep).join('/'), trails);
      },
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemapXml(readTrailIndex()) });
    },
  };
}

// The trail pages load Leaflet from unpkg as the global `L` (with an SRI hash),
// but @maplibre/maplibre-gl-leaflet imports the `leaflet` package. Bundling a
// second Leaflet would register its MapLibre layer on a copy the page never
// uses, so its `leaflet` import is answered with the page's global instead.
// It is only ever loaded (lazily, by trails/tracknotes-gl.ts) once `L` exists.
function leafletGlobalPlugin(): Plugin {
  const id = '\0leaflet-global';
  return {
    name: 'leaflet-global',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === 'leaflet' && importer?.includes('maplibre-gl-leaflet')) return id;
      return null;
    },
    load(loadId) {
      return loadId === id ? 'const L = globalThis.L;\nexport default L;\n' : null;
    },
  };
}

export default defineConfig({
  root: 'src/web',
  base: './',
  publicDir: '../../public',
  // Served as source in dev, so its `leaflet` import reaches leafletGlobalPlugin
  // rather than being pre-bundled with the npm package.
  optimizeDeps: { exclude: ['@maplibre/maplibre-gl-leaflet'], include: ['maplibre-gl'] },
  server: {
    fs: {
      // Allow serving files from the data directory
      allow: ['../..'],
    },
  },
  // waypointEditorPlugin is dev-only (`apply: 'serve'`): the local waypoint
  // editor's API at /__waypoint-editor, which writes data/trails. Its page,
  // admin-waypoints.html, is deliberately not a build input below.
  plugins: [
    leafletGlobalPlugin(),
    gpxImportDocPlugin(),
    planShellPlugin(),
    themeHeadPlugin(),
    landingStaticPlugin(),
    pageMetaPlugin(),
    waypointEditorPlugin(__dirname),
  ],
  build: {
    outDir: '../../dist',
    emptyOutDir: true,
    // Vite 8's default target is Baseline Widely Available (Safari 16.4,
    // Chrome 111), which would leave older phone browsers on a blank page.
    // Pin Vite 6's 'modules' default so the supported floor stays where it was
    // until someone decides to move it (docs/architecture/web-ui.md).
    target: ['es2020', 'edge88', 'firefox78', 'chrome87', 'safari14'],
    rolldownOptions: {
      input: {
        main: resolve(__dirname, 'src/web/index.html'),
        // User GPX import pages. These sit at the top level of src/web on
        // purpose: src/web/trails/<id>/ is gitignored and regenerated by
        // build:trails, so anything hand-written there would be transient.
        upload: resolve(__dirname, 'src/web/upload.html'),
        'how-import-works': resolve(__dirname, 'src/web/how-import-works.html'),
        'my-trail': resolve(__dirname, 'src/web/my-trail.html'),
        'my-plan': resolve(__dirname, 'src/web/my-plan.html'),
        'my-resupply': resolve(__dirname, 'src/web/my-resupply.html'),
        // The read-only view of a plan somebody shared a link to (`?s=<id>`).
        'shared-plan': resolve(__dirname, 'src/web/shared-plan.html'),
        // A community route's public page (`?id=c_…`) and the admin review
        // queue (unlinked, noindex). Spec: plans/community-routes.md.
        'community-route': resolve(__dirname, 'src/web/community-route.html'),
        'admin-community': resolve(__dirname, 'src/web/admin-community.html'),
        // Reported comments and shared hiker waypoints (unlinked, noindex).
        'admin-moderation': resolve(__dirname, 'src/web/admin-moderation.html'),
        // The live waypoint description editor (unlinked, noindex): writes the
        // synced descriptions phones show over the bundled ones.
        'admin-descriptions': resolve(__dirname, 'src/web/admin-descriptions.html'),
        // Dynamically include all generated trail pages
        ...getTrailInputs(),
      },
    },
  },
  resolve: {
    alias: {
      '@lib': resolve(__dirname, 'src/lib'),
    },
  },
});
