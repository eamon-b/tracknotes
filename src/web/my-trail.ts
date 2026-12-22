/**
 * Boot script for `my-trail.html` — the trail page for a user-imported GPX.
 *
 * Same viewer as a bundled trail page; the only difference is where the trail
 * object comes from. Bundled pages let `initTrailViewer` fetch
 * `/data/generated/{id}.json`; here the record is read out of IndexedDB and
 * handed in, because an imported trail exists nowhere but this browser.
 */

import { clearDirectionPreference, initTrailViewer, setTrailName, setTrailPois } from './trails/trail-viewer';
import { clearPlanStorage } from './trails/plan-state';
import { dedupCandidates, markDuplicatePois, markSelfDuplicatePois } from '@lib/poi-dedup';
import { dropNoisePois } from '@lib/poi-noise';
import { thinUrbanPois } from '@lib/poi-urban';
import type { ProcessedTrail, TrailPOI } from '@lib/trail-types';
import {
  deleteTrail,
  getTrail,
  isIndexedDbAvailable,
  putTrail,
  renameTrail,
  storageErrorText,
  updateTrailPois,
} from './imported-trails-db';
import { initTracknotesExport } from './tracknotes-export';
import { escapeHtml, getQueryParam, overpassEndpointOverride } from './web-utils';

function panel(id: string): HTMLElement | null {
  return document.getElementById(id);
}

/**
 * Show exactly one of the three page states. `.panel` is `display:none` until
 * it also carries `.active`, so both the class and the `hidden` attribute have
 * to move together.
 */
function showPanel(id: 'loading-panel' | 'missing-panel' | 'trail-panel'): void {
  for (const candidate of ['loading-panel', 'missing-panel', 'trail-panel'] as const) {
    const node = panel(candidate);
    if (!node) continue;
    const active = candidate === id;
    node.classList.toggle('active', active);
    node.hidden = !active;
  }
}

/** Fill in the bits a bundled page gets from `{{…}}` template substitution. */
function applyTrailIdentity(name: string, trailId: string): void {
  document.title = `${name} - Tracknotes`;

  // textContent, not innerHTML: `name` is whatever the user typed on upload.
  const title = document.getElementById('trail-title');
  if (title) title.textContent = name;

  const crumb = document.getElementById('breadcrumb-name');
  if (crumb) crumb.textContent = name;

  const planLink = document.getElementById('plan-link') as HTMLAnchorElement | null;
  if (planLink) planLink.href = `./my-plan.html?id=${encodeURIComponent(trailId)}`;
  const resupplyLink = document.getElementById('resupply-link') as HTMLAnchorElement | null;
  if (resupplyLink) resupplyLink.href = `./my-resupply.html?id=${encodeURIComponent(trailId)}`;
}

// === Waypoint category corrections ===
//
// Classification is a guess (a `<type>` we don't know, a name with no keyword in
// it), and this page is the only place a wrong guess can be fixed: the trail
// lives in this browser's IndexedDB and nowhere else. The viewer owns the
// control; everything below owns making the correction durable.

/**
 * Set `type` on every stored copy of one waypoint. Returns how many it touched.
 *
 * A single waypoint id legitimately appears in more than one of these lists. The
 * importer mints one id per *source* waypoint and then files it by geometry: on
 * the main route if it is close enough, in `offTrailWaypoints` if it is not, and
 * additionally under an alternate or side trip whose line runs past it. The map
 * marker, the datasheet row and the plan calculator each read a different one of
 * those lists — so updating only the first match would leave one place calling
 * a spot a water source while another still calls it a point of interest.
 */
function setWaypointType(trail: ProcessedTrail, waypointId: string, nextType: string): number {
  let matches = 0;

  for (const wp of trail.waypoints ?? []) {
    if (wp.id === waypointId) {
      wp.type = nextType;
      matches++;
    }
  }
  for (const wp of trail.offTrailWaypoints ?? []) {
    if (wp.id === waypointId) {
      wp.type = nextType;
      matches++;
    }
  }
  for (const variant of [...(trail.alternates ?? []), ...(trail.sideTrips ?? [])]) {
    for (const wp of variant.waypoints ?? []) {
      if (wp.id === waypointId) {
        wp.type = nextType;
        matches++;
      }
    }
  }

  return matches;
}

/**
 * Read-modify-write the stored record.
 *
 * The record is re-read here rather than reusing the one this page booted from,
 * so a correction is applied to the freshest stored copy and can never carry a
 * stale sibling field back over a newer write. Nothing the viewer handed us is
 * mutated, and nothing is mutated at all unless `putTrail` resolves.
 */
async function saveWaypointType(trailId: string, waypointId: string, nextType: string): Promise<void> {
  if (!isIndexedDbAvailable()) {
    throw new Error("this browser can't store changes (IndexedDB is unavailable)");
  }

  const record = await getTrail(trailId);
  if (!record) {
    throw new Error('this trail is no longer in this browser’s storage');
  }
  if (setWaypointType(record.trail, waypointId, nextType) === 0) {
    throw new Error('that waypoint is not in the stored copy of this trail');
  }

  try {
    await putTrail(record);
  } catch (err) {
    throw new Error(storageErrorText(err), { cause: err });
  }
}

/**
 * Serialised write queue.
 *
 * Two rows edited in quick succession are two independent read-modify-write
 * cycles over the *whole* trail record, so running them concurrently would let
 * the slower one write back a copy that predates the faster one's change —
 * silently undoing it. Chaining them means every write reads what the previous
 * one stored. A rejected write does not break the chain.
 */
let typeWriteQueue: Promise<void> = Promise.resolve();

function queueWrite<T>(write: () => Promise<T>): Promise<T> {
  const run = typeWriteQueue.then(write);
  typeWriteQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function queueWaypointTypeWrite(trailId: string, waypointId: string, nextType: string): Promise<void> {
  return queueWrite(() => saveWaypointType(trailId, waypointId, nextType));
}

/** The longest name the box on upload.html takes. */
const TRAIL_NAME_MAX = 120;

/**
 * Rename: the name was otherwise fixed at import. In the queue with the
 * category edits, whose read-modify-write would put the old name back.
 */
function initRenameButton(trailId: string, trail: ProcessedTrail): void {
  const button = document.getElementById('rename-trail-btn') as HTMLButtonElement | null;
  if (!button) return;

  button.addEventListener('click', () => {
    const current = trail.config.name;
    const name = window.prompt('Trail name', current)?.trim().slice(0, TRAIL_NAME_MAX);
    if (!name || name === current) return;
    button.disabled = true;
    void queueWrite(() => renameTrail(trailId, name))
      .then(found => {
        if (!found) throw new Error('it is no longer in this browser’s storage');
        // The exports and the delete prompt read this object, the viewer its own.
        trail.config.name = name;
        trail.config.shortName = name;
        setTrailName(name);
        applyTrailIdentity(name, trailId);
      })
      .catch((err: unknown) => {
        window.alert(`Could not rename this trail: ${storageErrorText(err)}.`);
      })
      .finally(() => {
        button.disabled = false;
      });
  });
}

// === OpenStreetMap points of interest ===
//
// A bundled trail's `pois` array is build output (`scripts/fetch-pois.ts`). An
// imported trail has no build, so the browser asks Overpass itself — see
// `./poi-enrich`. Everything below is the panel around that call: progress,
// cancellation, persistence, and handing the result to the viewer.

/** Panel copy for the six OSM POI families. */
const POI_CATEGORY_LABELS: Record<string, string> = {
  water: 'Water',
  camping: 'Camping',
  resupply: 'Shops & resupply',
  restaurant: 'Restaurants & cafes',
  transport: 'Transport',
  emergency: 'Emergency',
};

function countByCategory(pois: TrailPOI[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const poi of pois) {
    counts.set(poi.category, (counts.get(poi.category) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

/**
 * Wire the "Find points of interest" panel.
 *
 * `trail` is the same object the viewer holds, so writing `pois` onto it keeps
 * the in-memory trail, the stored record and the map in step without a reload.
 * The stored record is updated through `updateTrailPois`, which re-reads inside
 * its own transaction — enrichment takes minutes, and a waypoint category the
 * user fixed meanwhile must not be written back over.
 */
function initPoiPanel(trailId: string, trail: ProcessedTrail): void {
  const findBtn = document.getElementById('find-pois-btn') as HTMLButtonElement | null;
  const cancelBtn = document.getElementById('cancel-pois-btn') as HTMLButtonElement | null;
  const removeBtn = document.getElementById('remove-pois-btn') as HTMLButtonElement | null;
  const progress = document.getElementById('poi-progress');
  const progressBar = document.getElementById('poi-progress-bar') as HTMLProgressElement | null;
  const progressText = document.getElementById('poi-progress-text');
  const countsList = document.getElementById('poi-counts');
  const warning = document.getElementById('poi-warning');
  const attribution = document.getElementById('poi-attribution');
  const blurb = document.getElementById('poi-blurb');
  if (!findBtn || !cancelBtn || !removeBtn) return;

  /**
   * Dev-build override, e.g. `?overpass=https://overpass.kumi.systems/api/interpreter`.
   * Ignored in production and for anything but https — see the helper.
   */
  const endpointOverride = overpassEndpointOverride(window.location.search, import.meta.env.DEV);

  let controller: AbortController | null = null;

  /** The panel's "never searched" copy, restored when the POIs are removed. */
  const defaultBlurb = blurb?.textContent ?? '';

  const setWarning = (message: string | null): void => {
    if (!warning) return;
    // textContent: an Overpass failure message is server-supplied text.
    warning.textContent = message ?? '';
    warning.hidden = message === null;
  };

  const setProgress = (message: string, current?: number, total?: number): void => {
    if (progressText) progressText.textContent = message;
    if (progressBar) {
      if (typeof current === 'number' && typeof total === 'number' && total > 0) {
        progressBar.max = total;
        progressBar.value = current;
      } else {
        // Removing `value` is what makes a <progress> indeterminate.
        progressBar.removeAttribute('value');
      }
    }
    if (progress) progress.hidden = false;
  };

  /**
   * What the panel believes it has.
   *
   * Deliberately not read back off `trail.pois`: the viewer owns that field
   * once it has been handed a list, and it writes `[]` where the panel means
   * "never searched". Those are different sentences to the user.
   */
  let panelPois: TrailPOI[] | null = trail.pois ?? null;

  /** Reflect what the panel currently has. */
  const render = (): void => {
    const pois = panelPois;
    const found = pois?.length ?? 0;

    if (countsList) {
      countsList.hidden = !pois || found === 0;
      countsList.innerHTML = pois
        ? countByCategory(pois)
            .map(
              ([category, count]) =>
                `<li class="poi-count">${escapeHtml(
                  POI_CATEGORY_LABELS[category] ?? category
                )}: ${escapeHtml(count)}</li>`
            )
            .join('')
        : '';
    }
    if (attribution) attribution.hidden = !pois;
    removeBtn.hidden = !pois;
    findBtn.textContent = pois ? 'Search again' : 'Find points of interest (OpenStreetMap)';
    if (blurb) {
      if (!pois) {
        blurb.textContent = defaultBlurb;
      } else if (found === 0) {
        blurb.textContent = 'No OpenStreetMap points of interest were found within 2 km of this trail.';
      } else {
        blurb.textContent =
          `${found} OpenStreetMap point${found === 1 ? '' : 's'} of interest within 2 km of this trail. ` +
          'They are shown on the map only — your waypoints are untouched.';
      }
    }
  };

  const setBusy = (busy: boolean): void => {
    findBtn.disabled = busy;
    removeBtn.disabled = busy;
    cancelBtn.hidden = !busy;
    if (progress) progress.hidden = !busy;
  };

  /**
   * Persist first, then show. A POI that was not stored must not look stored,
   * so this writes IndexedDB before it touches the page.
   *
   * `trail` is the object the viewer and the Tracknotes export both hold, so it
   * is updated too — otherwise an export taken straight after a search would
   * ship the trail without its POIs.
   */
  const store = async (found: TrailPOI[] | null): Promise<void> => {
    // Flag the POIs this trail's own waypoints already cover before anything
    // persists them, so the hidden-duplicate state survives a reload and rides
    // along in the Tracknotes export. See plans/poi-waypoint-dedup.md.
    const pois =
      found === null
        ? null
        : (markSelfDuplicatePois(thinUrbanPois(markDuplicatePois(dropNoisePois(found), dedupCandidates(trail)))) ?? []);
    const saved = await updateTrailPois(trailId, pois);
    panelPois = pois;
    if (pois === null) {
      delete trail.pois;
    } else {
      trail.pois = pois;
    }
    render();
    // Clearing is `[]`, not `undefined`: the viewer sorts what it is given, and
    // an empty list is how it is told to draw nothing.
    setTrailPois(pois ?? []);
    if (!saved) {
      setWarning(
        'These points of interest could not be saved — this trail is no longer in ' +
          "this browser's storage. They will disappear when you reload the page."
      );
    }
  };

  findBtn.disabled = false;
  render();

  findBtn.addEventListener('click', () => {
    if (controller) return;
    controller = new AbortController();
    const signal = controller.signal;

    setWarning(null);
    setBusy(true);
    setProgress('Preparing the search corridor…');

    void (async () => {
      try {
        const { enrichImportedTrail } = await import('./poi-enrich');
        const result = await enrichImportedTrail(trail, {
          signal,
          endpoint: endpointOverride,
          onProgress: p => setProgress(p.message, p.current, p.total),
        });

        try {
          await store(result.pois);
        } catch (err: unknown) {
          setWarning(
            `Found ${result.pois.length} points of interest, but they could not be saved: ` +
              `${storageErrorText(err)}.`
          );
          return;
        }

        if (result.failedChunks.length > 0) {
          setWarning(
            `${result.failedChunks.length} of ${result.queryChunks} search areas failed, ` +
              'so part of the trail was not covered. Searching again will retry them. ' +
              `(${result.failedChunks[0].error})`
          );
        }
      } catch (err: unknown) {
        if (signal.aborted) {
          setWarning('Search cancelled. Nothing was changed.');
        } else {
          console.error('POI search failed', err);
          setWarning(`Could not reach OpenStreetMap: ${err instanceof Error ? err.message : String(err)}`);
        }
      } finally {
        controller = null;
        setBusy(false);
      }
    })();
  });

  cancelBtn.addEventListener('click', () => {
    controller?.abort();
    cancelBtn.hidden = true;
    setProgress('Cancelling…');
  });

  removeBtn.addEventListener('click', () => {
    if (!window.confirm('Remove the OpenStreetMap points of interest from this trail?')) {
      return;
    }
    setWarning(null);
    removeBtn.disabled = true;
    void store(null)
      .catch((err: unknown) => {
        setWarning(`Could not remove them: ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        removeBtn.disabled = false;
      });
  });
}

function initDeleteButton(trailId: string, trail: ProcessedTrail): void {
  const button = document.getElementById('delete-trail-btn') as HTMLButtonElement | null;
  if (!button) return;

  button.addEventListener('click', () => {
    if (!window.confirm(`Delete "${trail.config.name}"? This removes it from this browser for good.`)) {
      return;
    }
    button.disabled = true;
    button.textContent = 'Deleting…';
    void deleteTrail(trailId)
      .then(() => {
        // The IndexedDB record is only part of this trail; the plan and the
        // direction toggle live in localStorage under the same id. Because that
        // id is a content hash of the source GPX, re-importing the very same
        // file lands on it again — so anything left behind here would reappear
        // attached to what the user believes is a brand-new trail.
        clearPlanStorage(trailId);
        clearDirectionPreference(trailId);
        window.location.href = './';
      })
      .catch((err: unknown) => {
        button.disabled = false;
        button.textContent = 'Delete trail';
        window.alert(`Could not delete this trail: ${err instanceof Error ? err.message : String(err)}`);
      });
  });
}

async function init(): Promise<void> {
  const trailId = getQueryParam(window.location.search, 'id');

  if (!trailId || !isIndexedDbAvailable()) {
    showPanel('missing-panel');
    return;
  }

  let record;
  try {
    record = await getTrail(trailId);
  } catch {
    record = null;
  }

  if (!record) {
    showPanel('missing-panel');
    return;
  }

  // Captured out of the (nullable) `record` so the callback below closes over a
  // plain string rather than relying on narrowing that TypeScript drops inside
  // a closure.
  const storedId = record.id;
  const name = record.trail.config.name || record.name;
  applyTrailIdentity(name, record.id);
  // An imported trail lives only in this browser's IndexedDB, so this download
  // is the entire bridge to the phone — trail verbatim, plus the plan made for
  // it on `my-plan.html` when there is one (see `./tracknotes-export`).
  initTracknotesExport({ trail: () => record.trail, planTrailId: record.trail.config.id });
  initPoiPanel(storedId, record.trail);
  record.trail.config.name = name;
  initRenameButton(storedId, record.trail);
  initDeleteButton(record.id, record.trail);

  // The panel must be laid out before the viewer runs: Leaflet and the
  // elevation canvas both size themselves from the live bounding box.
  showPanel('trail-panel');
  await initTrailViewer(record.id, record.trail, {
    // Only an imported trail gets this: a bundled trail's JSON is build output.
    onWaypointTypeChange: (waypointId, nextType) => queueWaypointTypeWrite(storedId, waypointId, nextType),
  });
}

/**
 * A throw inside the viewer would otherwise leave the page stuck on a
 * half-drawn trail panel with an unhandled rejection in the console. The
 * "not found" panel is a worse trail page and a much better error message.
 */
function initSafely(): void {
  void init().catch((err: unknown) => {
    console.error('Could not open this trail', err);
    showPanel('missing-panel');
  });
}

initSafely();
