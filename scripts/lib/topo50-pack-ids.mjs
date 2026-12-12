/**
 * The NZ Topo50 packs on the tile host, for `e2e-tile-check.mjs --topo50`,
 * which runs on Node built-ins and so cannot import `topo50-pack.ts`.
 * `topo50-pack.test.ts` holds this list to `allTopo50PackIds()` there.
 */
export const TOPO50_PACK_IDS = Object.freeze(['te_araroa.topo50-north', 'te_araroa.topo50-south']);
