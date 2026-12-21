/**
 * Vite's compile-time environment, as the web pages use it.
 *
 * Only `VITE_*` names reach the browser bundle (Vite's default `envPrefix`),
 * and every one of them is public: it is inlined into the JavaScript the site
 * ships, so nothing secret may ever be added here.
 *
 * `VITE_API_BASE_URL` is the comments/plans API origin
 * (`https://api.tracknotes.info`, or a local `wrangler dev` server).
 * Leaving it unset is a supported configuration: the planner then keeps plans
 * in `localStorage` alone and hides the Sync and Share buttons entirely.
 *
 * `VITE_BASEMAP_TILE_URL` (default `https://tiles.tracknotes.info`) and
 * `VITE_CONTOUR_TILE_URL` (default `https://tiles.contour-map-tiles.net`) are
 * the origins the Tracknotes basemap loads its tiles from
 * (`trails/basemaps.ts`): set them to a local tile server to try a new archive
 * before it is uploaded.
 */

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_BASEMAP_TILE_URL?: string;
  readonly VITE_CONTOUR_TILE_URL?: string;
  /** Vite's own: true under `vite dev` (and Vitest), false in a production build. */
  readonly DEV: boolean;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
  /** Vite's compile-time glob import (`admin-descriptions.ts` bundles each trail's descriptions.json with it). */
  readonly glob: import('vite/types/importGlob').ImportGlobFunction;
}

/**
 * Vite bundles a stylesheet imported for its side effect (`tracknotes-gl.ts` imports MapLibre's).
 * TypeScript 6 checks that side-effect imports resolve (`noUncheckedSideEffectImports` is on by default), so CSS needs a module declaration.
 */
declare module '*.css' {}

/** A dependency's worker script that Vite bundles on its own, giving its URL (`tracknotes-gl.ts`, MapLibre's). */
declare module '*?worker&url' {
  const url: string;
  export default url;
}
