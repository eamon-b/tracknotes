/**
 * The "For your watch" dialog: a stretch of the route as a file sized for a
 * GPS watch, with the steps that remain in the watch maker's own app.
 *
 * One dialog for the plan page (the Export menu and each day card) and the
 * trail page (the export row). It decides nothing about the route: the host
 * hands over the trail as the page shows it (direction applied, the plan's
 * alternates spliced in), the hiker's fields go to `@lib/watch-export`
 * `exportForWatch`, and what comes back is shown as it is: one file per
 * continuous stretch, with the lines of `watchStatsText`.
 *
 * Every figure is the hiker's. The brand is picked, never guessed, and its
 * preset only seeds the editable budget fields; the type checklist starts with
 * `DEFAULT_EXCLUDED_WAYPOINT_TYPES` unticked, in view; a FIT file's pace starts
 * from the page's own pace input where it has one and is empty where it has
 * none. The fields are kept per device through the host (`watch-export-prefs`).
 *
 * The markup is built here and appended to the page once, so the pages only
 * carry the buttons that open it.
 */

import type { ComputedDay } from '@lib/plan-types';
import {
  UNSUPPORTED_WATCHES,
  WATCH_BRANDS,
  WATCH_BRAND_ORDER,
  isWatchBrandId,
  watchBrandTestedNote,
} from '@lib/watch-brands';
import {
  WATCH_BUDGET_MAX,
  WATCH_BUDGET_MIN,
  WATCH_PACE_MAX_KMH,
  WATCH_PACE_MIN_KMH,
  WATCH_FORMATS,
  WATCH_OFF_ROUTE_NOTE,
  WATCH_PACE_NOTE,
  WATCH_WAYPOINTS_NOTE,
  exportForWatch,
  usableWatchBudget,
  usableWatchPace,
  watchPaceModelFor,
  watchStatsText,
  type WatchBudget,
  type WatchExportFile,
  type WatchExportRange,
  type WatchExportTrail,
  type WatchFormat,
  type WatchPace,
} from '@lib/watch-export';
import {
  WATCH_PRESETS,
  placedWaypoints,
  rangeBetweenWaypoints,
  rangeOfDays,
  rangeOfResupplyLegs,
  waypointTypesInRange,
  type PlanStopInput,
  type WaypointTypeCount,
} from '@lib/watch-route';
import { escapeHtml } from '../web-utils';
import { downloadBytes, downloadText } from './plan-export-ui';
import { watchBudgetFor } from '@lib/watch-prefs';
import { webWatchPrefsForBrand, type WebWatchPrefs } from './watch-export-prefs';

/** A resupply leg as the dialog needs it: where it runs on the route, and the stops at its ends. */
export interface WatchExportLeg {
  fromKm: number;
  toKm: number;
  fromName?: string;
  toName?: string;
}

/** The hiker's plan, where the page has one with days in it. */
export interface WatchExportPlanContext {
  /** The planned days, in active route km (`computePlanDays`), without the unplanned tail. */
  days: readonly ComputedDay[];
  /** The plan's night and resupply stops for an export of these days (`planStopsForExport`). */
  planStops(days: readonly ComputedDay[]): PlanStopInput[];
  /**
   * The resupply legs between the stops the hiker ticked (`computeResupplyLegs`:
   * active route km, turn-off to turn-off), the run to the trail end included.
   * Absent or empty when no stop is ticked, and then no leg range is offered.
   */
  resupplyLegs?: readonly WatchExportLeg[];
}

export interface WatchExportHost {
  /** The route as the page shows it now: direction applied, the plan's alternates spliced in. */
  trail(): WatchExportTrail;
  /** The plan's days; absent or null where there is no plan, and then no per-day range is offered. */
  plan?(): WatchExportPlanContext | null;
  /** The page's own pace input (km/h), where it has one: the FIT pace field starts from it. */
  paceKmh?(): number;
  /** The trail's public page, for the GPX's link. */
  link?(): string | undefined;
  /** The dialog's fields as this device last left them. */
  prefs(): WebWatchPrefs | undefined;
  savePrefs(prefs: WebWatchPrefs): void;
  /** The clock the FIT start time starts from. Injected for tests. */
  now?(): Date;
}

export interface WatchExportOpenOptions {
  /** Open on this day of the plan (a day card's button). */
  dayIndex?: number;
  /** Where focus goes when the dialog closes, when the opener itself will be hidden by then. */
  returnFocus?: HTMLElement | null;
}

export interface WatchExportController {
  open(options?: WatchExportOpenOptions): void;
}

type RangeMode = 'day' | 'days' | 'leg' | 'waypoints' | 'whole';

const RANGE_LABELS: Record<RangeMode, string> = {
  day: 'One day of your plan',
  days: 'Several days of your plan',
  leg: 'One resupply leg',
  waypoints: 'Between two waypoints',
  whole: 'The whole trail',
};

export const WATCH_WHOLE_TRAIL_NOTE =
  'One file for the whole trail. On a long trail the line is thinned a long way to fit, and the figures below say how far it strays from the track. A day or a section follows the trail more closely.';

export const WATCH_LEG_NOTE =
  'The course runs from turn-off to turn-off: a walk off the route to a resupply stop is not on the watch.';

export const WATCH_NO_BRAND_NOTE = 'Choose your watch to see what it can hold and how to load the file.';

const BUDGET_FIELDS: readonly { key: keyof WatchBudget; id: string; label: string }[] = [
  { key: 'maxTrackPoints', id: 'watch-track-points', label: 'Track points' },
  { key: 'maxCoursePoints', id: 'watch-waypoints', label: 'Waypoints' },
  { key: 'courseNameChars', id: 'watch-course-name', label: 'Route name length' },
  { key: 'pointNameChars', id: 'watch-point-name', label: 'Waypoint name length' },
];

const DIALOG_HTML = `<dialog id="watch-dialog" class="watch-dialog" aria-labelledby="watch-title">
  <form id="watch-form" class="watch-form" novalidate>
    <div class="watch-head">
      <h2 id="watch-title" class="watch-title">For your watch</h2>
      <button type="button" id="watch-close" class="watch-close" aria-label="Close">&times;</button>
    </div>
    <div class="watch-body">
      <p class="watch-intro">A stretch of the route as a file your watch can follow, with the waypoints along it.</p>
      <div class="watch-row">
        <label class="watch-label" for="watch-brand">Your watch</label>
        <select id="watch-brand" class="watch-input" autofocus>
          <option value="">Choose your watch…</option>
          ${WATCH_BRAND_ORDER.map(
            id => `<option value="${escapeHtml(id)}">${escapeHtml(WATCH_BRANDS[id].label)}</option>`
          ).join('')}
        </select>
      </div>
      <p id="watch-no-brand" class="watch-note">${escapeHtml(WATCH_NO_BRAND_NOTE)}</p>

      <div id="watch-settings" hidden>
        <fieldset class="watch-group">
          <legend>What to send</legend>
          <div class="watch-row">
            <label class="watch-label" for="watch-range">Stretch</label>
            <select id="watch-range" class="watch-input"></select>
          </div>
          <div id="watch-range-day" class="watch-row" hidden>
            <label class="watch-label" for="watch-day">Day</label>
            <select id="watch-day" class="watch-input"></select>
          </div>
          <div id="watch-range-days" hidden>
            <div class="watch-row">
              <label class="watch-label" for="watch-day-from">From</label>
              <select id="watch-day-from" class="watch-input"></select>
            </div>
            <div class="watch-row">
              <label class="watch-label" for="watch-day-to">To</label>
              <select id="watch-day-to" class="watch-input"></select>
            </div>
          </div>
          <div id="watch-range-leg" class="watch-row" hidden>
            <label class="watch-label" for="watch-leg">Leg</label>
            <select id="watch-leg" class="watch-input"></select>
          </div>
          <div id="watch-range-waypoints" hidden>
            <div class="watch-row">
              <label class="watch-label" for="watch-wp-from">From</label>
              <select id="watch-wp-from" class="watch-input"></select>
            </div>
            <div class="watch-row">
              <label class="watch-label" for="watch-wp-to">To</label>
              <select id="watch-wp-to" class="watch-input"></select>
            </div>
          </div>
          <p id="watch-range-note" class="watch-note" hidden></p>
        </fieldset>

        <fieldset class="watch-group">
          <legend>What your watch can hold</legend>
          <div class="watch-budget">
            ${BUDGET_FIELDS.map(
              f => `<div class="watch-budget-field">
              <label class="watch-label" for="${f.id}">${escapeHtml(f.label)}</label>
              <input type="number" id="${f.id}" class="watch-input" min="${WATCH_BUDGET_MIN[f.key]}" max="${WATCH_BUDGET_MAX[f.key]}" step="1" inputmode="numeric" />
            </div>`
            ).join('')}
          </div>
          <p id="watch-budget-note" class="watch-note"></p>
          <div id="watch-budget-actions" class="watch-actions"></div>
        </fieldset>

        <fieldset class="watch-group">
          <legend>Waypoints to include</legend>
          <div id="watch-types" class="watch-types"></div>
          <p class="watch-note">${escapeHtml(WATCH_WAYPOINTS_NOTE)}</p>
        </fieldset>

        <fieldset class="watch-group">
          <legend>File</legend>
          <div id="watch-formats" class="watch-formats"></div>
          <label class="watch-check">
            <input type="checkbox" id="watch-ascii" />
            <span>Plain letters in names (Ōtaki becomes Otaki)</span>
          </label>
          <div id="watch-fit" hidden>
            <div class="watch-row">
              <label class="watch-label" for="watch-pace">Your pace (km/h)</label>
              <input type="number" id="watch-pace" class="watch-input" min="${WATCH_PACE_MIN_KMH}" max="${WATCH_PACE_MAX_KMH}" step="0.1" inputmode="decimal" required />
            </div>
            <div class="watch-row">
              <label class="watch-label" for="watch-start">Start time</label>
              <input type="datetime-local" id="watch-start" class="watch-input" required />
            </div>
            <p class="watch-note"><span id="watch-pace-model"></span> ${escapeHtml(WATCH_PACE_NOTE)}</p>
          </div>
        </fieldset>

        <div id="watch-result" class="watch-result" role="status" aria-live="polite"></div>

        <section id="watch-steps" class="watch-steps" aria-labelledby="watch-steps-title"></section>

        <details class="watch-unsupported">
          <summary>Watches that cannot follow a route</summary>
          <ul>
            ${UNSUPPORTED_WATCHES.map(
              w => `<li><strong>${escapeHtml(w.label)}.</strong> ${escapeHtml(w.note)}</li>`
            ).join('')}
          </ul>
        </details>
      </div>
    </div>
  </form>
</dialog>`;

/** Download one watch file, text or binary. */
export function downloadWatchFile(file: WatchExportFile): void {
  if (typeof file.contents === 'string') {
    downloadText(file.fileName, `${file.mimeType};charset=utf-8`, file.contents);
  } else {
    downloadBytes(file.fileName, file.mimeType, file.contents);
  }
}

/** A bundled trail's own page (`…/trails/<id>/`), from the address of any page under it. */
export function bundledTrailLink(location: Pick<Location, 'origin' | 'pathname'>): string | undefined {
  const match = location.pathname.match(/^(.*\/trails\/[^/]+\/)/);
  return match ? `${location.origin}${match[1]}` : undefined;
}

/** `YYYY-MM-DDTHH:MM` in local time: the value a `datetime-local` input takes. */
function localDateTimeValue(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function options(rows: readonly { value: string; label: string }[], selected: string): string {
  return rows
    .map(
      row =>
        `<option value="${escapeHtml(row.value)}"${row.value === selected ? ' selected' : ''}>${escapeHtml(row.label)}</option>`
    )
    .join('');
}

/** The lines the dialog shows for one file. Everything from the trail or the plan is escaped. */
function fileHtml(file: WatchExportFile, index: number): string {
  const { stats } = file;
  const text = watchStatsText(stats);
  const facts = [`${stats.distanceKm.toFixed(1)} km`];
  // The parts of a stretch cut by a route break share its name, so say which km each one is.
  if (stats.part) facts.unshift(`km ${stats.fromKm.toFixed(1)} to ${stats.toKm.toFixed(1)}`);
  if (stats.ascentM !== null && stats.descentM !== null) {
    facts.push(`+${Math.round(stats.ascentM)} m / −${Math.round(stats.descentM)} m`);
  }
  if (stats.estimatedHours !== undefined) facts.push(`${stats.estimatedHours.toFixed(1)} h at your pace`);
  const lines = [
    text.accuracy,
    text.longestGap,
    text.waypoints,
    ...(text.moved ? [text.moved] : []),
    ...(text.atStart ? [text.atStart] : []),
    ...(text.shared ? [text.shared] : []),
  ];
  return `<li class="watch-file">
      <div class="watch-file-head">
        <span class="watch-file-name">${escapeHtml(file.courseName)}</span>
        <span class="watch-file-facts">${escapeHtml(facts.join(' · '))}</span>
      </div>
      <ul class="watch-file-stats">${lines.map(line => `<li>${escapeHtml(line)}</li>`).join('')}</ul>
      <button type="button" class="watch-btn is-primary" data-watch-file="${index}">Download ${escapeHtml(file.fileName)}</button>
    </li>`;
}

/**
 * Add the dialog to the page and return the handle that opens it. Safe to call
 * on a page without the buttons: the dialog is only shown through `open`.
 */
export function initWatchExport(host: WatchExportHost): WatchExportController {
  document.getElementById('watch-dialog')?.remove();
  document.body.insertAdjacentHTML('beforeend', DIALOG_HTML);
  const dialog = document.getElementById('watch-dialog') as HTMLDialogElement;
  const byId = <T extends HTMLElement>(id: string): T => dialog.querySelector(`#${id}`) as T;

  const brandSelect = byId<HTMLSelectElement>('watch-brand');
  const settings = byId<HTMLElement>('watch-settings');
  const noBrand = byId<HTMLElement>('watch-no-brand');
  const rangeSelect = byId<HTMLSelectElement>('watch-range');
  const daySelect = byId<HTMLSelectElement>('watch-day');
  const dayFromSelect = byId<HTMLSelectElement>('watch-day-from');
  const dayToSelect = byId<HTMLSelectElement>('watch-day-to');
  const legSelect = byId<HTMLSelectElement>('watch-leg');
  const wpFromSelect = byId<HTMLSelectElement>('watch-wp-from');
  const wpToSelect = byId<HTMLSelectElement>('watch-wp-to');
  const rangeNote = byId<HTMLElement>('watch-range-note');
  const budgetNote = byId<HTMLElement>('watch-budget-note');
  const budgetActions = byId<HTMLElement>('watch-budget-actions');
  const typesBox = byId<HTMLElement>('watch-types');
  const formatsBox = byId<HTMLElement>('watch-formats');
  const asciiBox = byId<HTMLInputElement>('watch-ascii');
  const fitBox = byId<HTMLElement>('watch-fit');
  const paceInput = byId<HTMLInputElement>('watch-pace');
  const paceModel = byId<HTMLElement>('watch-pace-model');
  const startInput = byId<HTMLInputElement>('watch-start');
  const result = byId<HTMLElement>('watch-result');
  const steps = byId<HTMLElement>('watch-steps');

  let prefs: WebWatchPrefs | undefined;
  let trail: WatchExportTrail = host.trail();
  let plan: WatchExportPlanContext | null = null;
  let files: WatchExportFile[] = [];
  /** The checklist as last drawn, so ticking a box does not redraw it under the pointer. */
  let typesKey = '';
  let returnFocus: HTMLElement | null = null;

  const save = (next: WebWatchPrefs): void => {
    prefs = next;
    host.savePrefs(next);
  };

  // --- Range -------------------------------------------------------------

  const waypointRows = (): { value: string; label: string; km: number; name: string }[] => {
    const seen = new Set<string>();
    const rows: { value: string; label: string; km: number; name: string }[] = [];
    // The library's own tidying: a waypoint it cannot place is not offered as an end.
    for (const wp of placedWaypoints(trail)) {
      if (!wp.id || seen.has(wp.id)) continue;
      seen.add(wp.id);
      rows.push({
        value: wp.id,
        label: `${wp.totalDistance.toFixed(1)} km  ${wp.name}`,
        km: wp.totalDistance,
        name: wp.name,
      });
    }
    return rows.sort((a, b) => a.km - b.km);
  };

  const fillRangeControls = (openOn?: number): void => {
    const days = plan?.days ?? [];
    const rows = waypointRows();
    const modes: RangeMode[] = [];
    if (days.length > 0) modes.push('day');
    if (days.length > 1) modes.push('days');
    const legs = plan?.resupplyLegs ?? [];
    if (legs.length > 0) modes.push('leg');
    if (rows.length > 1) modes.push('waypoints');
    modes.push('whole');
    rangeSelect.innerHTML = options(
      modes.map(mode => ({ value: mode, label: RANGE_LABELS[mode] })),
      modes[0]
    );

    const dayRows = days.map((day, i) => ({
      value: String(i),
      label: `Day ${day.dayNumber}: ${day.startName} → ${day.endName} (${day.distanceKm.toFixed(1)} km)`,
    }));
    const first = openOn !== undefined && openOn >= 0 && openOn < days.length ? openOn : 0;
    daySelect.innerHTML = options(dayRows, String(first));
    dayFromSelect.innerHTML = options(dayRows, String(first));
    dayToSelect.innerHTML = options(dayRows, String(Math.min(first + 1, Math.max(0, days.length - 1))));
    legSelect.innerHTML = options(
      legs.map((leg, i) => ({
        value: String(i),
        label: `${leg.fromName ?? `${leg.fromKm.toFixed(1)} km`} → ${leg.toName ?? `${leg.toKm.toFixed(1)} km`} (${(leg.toKm - leg.fromKm).toFixed(1)} km)`,
      })),
      '0'
    );
    wpFromSelect.innerHTML = options(rows, rows[0]?.value ?? '');
    wpToSelect.innerHTML = options(rows, rows[rows.length - 1]?.value ?? '');
  };

  /** The range the fields describe, the days it is made of, and a note to show under it. */
  const currentRange = (): { range: WatchExportRange; days: readonly ComputedDay[]; note: string } | null => {
    const mode = rangeSelect.value as RangeMode;
    const days = plan?.days ?? [];
    if (mode === 'day' || mode === 'days') {
      const from = Number(mode === 'day' ? daySelect.value : dayFromSelect.value);
      const to = Number(mode === 'day' ? daySelect.value : dayToSelect.value);
      const picked = days.slice(Math.min(from, to), Math.max(from, to) + 1);
      const span = rangeOfDays(picked);
      if (!span) return null;
      const firstDay = picked[0];
      const lastDay = picked[picked.length - 1];
      return {
        range: {
          ...span,
          day: {
            number: firstDay.dayNumber,
            ...(picked.length > 1 ? { through: lastDay.dayNumber } : {}),
            of: days.length,
          },
          fromName: firstDay.startName,
          toName: lastDay.endName,
        },
        days: picked,
        // The day card's distance includes a walk off the route; the watch's will not.
        note: picked.some(day => (day.offTrailKm ?? 0) > 0) ? WATCH_OFF_ROUTE_NOTE : '',
      };
    }
    if (mode === 'leg') {
      const leg = plan?.resupplyLegs?.[Number(legSelect.value)];
      const span = leg ? rangeOfResupplyLegs([leg]) : null;
      return span ? { range: span, days, note: WATCH_LEG_NOTE } : null;
    }
    if (mode === 'waypoints') {
      const span = rangeBetweenWaypoints(trail, wpFromSelect.value, wpToSelect.value);
      if (!span) return null;
      const rows = waypointRows();
      const a = rows.find(row => row.value === wpFromSelect.value);
      const b = rows.find(row => row.value === wpToSelect.value);
      const [start, end] = a && b && a.km > b.km ? [b, a] : [a, b];
      return { range: { ...span, fromName: start?.name, toName: end?.name }, days, note: '' };
    }
    // No end names: the library names one file by the trail itself, and the lettered parts of a
    // route with breaks by their own landings. A waypoint near an end is not the trail's name.
    return { range: { fromKm: 0, toKm: trail.track.totalDistance }, days, note: WATCH_WHOLE_TRAIL_NOTE };
  };

  // --- Fields ------------------------------------------------------------

  const asciiInForce = (current: WebWatchPrefs): boolean =>
    current.asciiNames ?? WATCH_FORMATS[current.format].asciiNames;

  /**
   * The limit fields holding a figure the dialog has refused. The figure stays in the field, where
   * the hiker can see and mend it, and never enters `prefs`: every handler saves `prefs` whole,
   * so one there would be stored by the next unrelated change, over the last good figure.
   */
  const refusedBudget = new Set<string>();

  /** Put every brand-dependent control in step with `prefs`. */
  const showPrefs = (): void => {
    brandSelect.value = prefs?.brand ?? '';
    settings.hidden = !prefs;
    noBrand.hidden = !!prefs;
    if (!prefs) return;
    const brand = WATCH_BRANDS[prefs.brand];
    const preset = WATCH_PRESETS[brand.preset];

    for (const field of BUDGET_FIELDS) {
      if (!refusedBudget.has(field.key)) byId<HTMLInputElement>(field.id).value = String(prefs.budget[field.key]);
    }
    budgetNote.textContent = [
      `These start from what is known about ${brand.label} watches. Change them to suit yours.`,
      ...(preset.note ? [preset.note] : []),
    ].join(' ');
    budgetActions.innerHTML = [
      `<button type="button" class="watch-btn" data-watch-budget="preset">Reset to the ${escapeHtml(preset.label)} figures</button>`,
      ...(preset.olderModels
        ? [
            `<button type="button" class="watch-btn" data-watch-budget="older">${escapeHtml(preset.olderModels.label)}: ${preset.olderModels.maxTrackPoints} track points</button>`,
          ]
        : []),
    ].join('');

    formatsBox.innerHTML =
      brand.formats.length > 1
        ? brand.formats
            .map(
              format => `<label class="watch-check">
            <input type="radio" name="watch-format" value="${escapeHtml(format)}"${format === prefs?.format ? ' checked' : ''} />
            <span>${escapeHtml(WATCH_FORMATS[format].label)}</span>
          </label>`
            )
            .join('')
        : `<p class="watch-note">The file is a ${escapeHtml(WATCH_FORMATS[brand.formats[0]].label)}.</p>`;
    asciiBox.checked = asciiInForce(prefs);
    fitBox.hidden = !WATCH_FORMATS[prefs.format].needsPace;

    const stepList = prefs.format === 'fit' && brand.fitSteps ? brand.fitSteps : brand.steps;
    const tested = watchBrandTestedNote(brand);
    steps.innerHTML = `<h3 id="watch-steps-title" class="watch-steps-title">How to load it: ${escapeHtml(brand.label)}</h3>
      <ol>${stepList.map(step => `<li>${escapeHtml(step)}</li>`).join('')}</ol>
      ${brand.fallback && prefs.format !== 'fit' ? `<p class="watch-note">${escapeHtml(brand.fallback)}</p>` : ''}
      ${brand.models ? `<p class="watch-note">${escapeHtml(brand.models)}</p>` : ''}
      ${tested ? `<p class="watch-note watch-untested">${escapeHtml(tested)}</p>` : ''}`;
  };

  const showRangeControls = (): void => {
    const mode = rangeSelect.value as RangeMode;
    byId<HTMLElement>('watch-range-day').hidden = mode !== 'day';
    byId<HTMLElement>('watch-range-days').hidden = mode !== 'days';
    byId<HTMLElement>('watch-range-leg').hidden = mode !== 'leg';
    byId<HTMLElement>('watch-range-waypoints').hidden = mode !== 'waypoints';
  };

  const showTypes = (types: readonly WaypointTypeCount[], current: WebWatchPrefs): void => {
    const excluded = new Set(current.excludeTypes);
    // Not keyed on the ticks: a box the hiker just changed already shows its state.
    const key = JSON.stringify(types.map(row => [row.type, row.count]));
    if (key === typesKey) return;
    typesKey = key;
    typesBox.innerHTML =
      types.length === 0
        ? '<p class="watch-note">No waypoints on this stretch.</p>'
        : types
            .map(
              row => `<label class="watch-check">
            <input type="checkbox" data-watch-type="${escapeHtml(row.type)}"${excluded.has(row.type) ? '' : ' checked'} />
            <span>${escapeHtml(row.label)} <span class="watch-count">${row.count}</span></span>
          </label>`
            )
            .join('');
  };

  // --- The files ---------------------------------------------------------

  const fail = (message: string): void => {
    files = [];
    result.innerHTML = `<p class="watch-error">${escapeHtml(message)}</p>`;
  };

  const compute = (): void => {
    showRangeControls();
    if (!prefs) return;
    const picked = currentRange();
    rangeNote.textContent = picked?.note ?? '';
    rangeNote.hidden = !picked?.note;
    if (!picked) return fail('Choose where the stretch starts and ends.');
    const planStops = plan ? plan.planStops(picked.days) : undefined;
    showTypes(waypointTypesInRange(trail, picked.range, planStops), prefs);

    for (const field of BUDGET_FIELDS) {
      if (refusedBudget.has(field.key) || !usableWatchBudget(field.key, prefs.budget[field.key])) {
        return fail(
          `${field.label} must be a whole number from ${WATCH_BUDGET_MIN[field.key]} to ${WATCH_BUDGET_MAX[field.key]}.`
        );
      }
    }

    const info = WATCH_FORMATS[prefs.format];
    // Which the library decides by the stretch; the dialog says which it is.
    paceModel.textContent =
      watchPaceModelFor(picked.range) === 'climb'
        ? 'Timed slower uphill, as your plan’s day times are, so the course ends at the day card’s hours.'
        : 'Timed at this pace over every kilometre, whatever the climb.';
    let pace: WatchPace | undefined;
    let startTime: number | undefined;
    if (info.needsPace) {
      const baseKmh = paceInput.value.trim() === '' ? NaN : Number(paceInput.value);
      // Refused, not replaced: the field is marked and the message says what it takes.
      const paceOk = usableWatchPace(baseKmh);
      if (paceOk) paceInput.removeAttribute('aria-invalid');
      else paceInput.setAttribute('aria-invalid', 'true');
      if (!paceOk) {
        return fail(
          `Enter your pace, from ${WATCH_PACE_MIN_KMH} to ${WATCH_PACE_MAX_KMH} km/h: the file states a time at every point, and it comes from this figure.`
        );
      }
      const start = new Date(startInput.value).getTime();
      if (!Number.isFinite(start)) return fail('Set the start time.');
      pace = { baseKmh, model: watchPaceModelFor(picked.range) };
      startTime = Math.floor(start / 1000);
    }

    try {
      files = exportForWatch({
        trail,
        range: picked.range,
        budget: prefs.budget,
        format: prefs.format,
        excludeTypes: prefs.excludeTypes,
        asciiNames: asciiInForce(prefs),
        planStops,
        pace,
        startTime,
        link: host.link?.(),
      });
    } catch (err) {
      // A RangeError is a budget too small for the stretch (it must at least hold both ends).
      if (err instanceof RangeError) {
        return fail('These figures cannot hold this stretch. Raise the track points, or choose a shorter stretch.');
      }
      console.error('Watch export failed', err);
      return fail('The file could not be made for this stretch.');
    }

    if (files.length === 0) {
      result.innerHTML = '<p class="watch-error">There is no route in this stretch.</p>';
      return;
    }
    const several =
      files.length > 1
        ? `<p class="watch-note">This stretch crosses a break in the route, such as a ferry or a road section, so it is ${files.length} files: one for each part you walk.</p>`
        : '';
    const all =
      files.length > 1
        ? `<button type="button" class="watch-btn" data-watch-file="all">Download all ${files.length} files</button>`
        : '';
    result.innerHTML = `${several}<ul class="watch-files">${files.map(fileHtml).join('')}</ul>${all}`;
  };

  // --- Events ------------------------------------------------------------

  brandSelect.addEventListener('change', () => {
    if (!isWatchBrandId(brandSelect.value)) {
      // "Choose your watch…" is not a watch: stay on the one picked.
      brandSelect.value = prefs?.brand ?? '';
      return;
    }
    refusedBudget.clear();
    save(webWatchPrefsForBrand(brandSelect.value, prefs));
    showPrefs();
    compute();
  });

  for (const select of [rangeSelect, daySelect, dayFromSelect, dayToSelect, legSelect, wpFromSelect, wpToSelect]) {
    select.addEventListener('change', compute);
  }
  startInput.addEventListener('change', compute);

  for (const field of BUDGET_FIELDS) {
    byId<HTMLInputElement>(field.id).addEventListener('change', event => {
      if (!prefs) return;
      const raw = (event.target as HTMLInputElement).value;
      const value = raw.trim() === '' ? NaN : Number(raw);
      // An unusable entry is not kept, here or in storage: the message says what the field needs.
      if (usableWatchBudget(field.key, value)) {
        refusedBudget.delete(field.key);
        save({ ...prefs, budget: { ...prefs.budget, [field.key]: value } });
      } else {
        refusedBudget.add(field.key);
      }
      compute();
    });
  }

  budgetActions.addEventListener('click', event => {
    const action = (event.target as HTMLElement).closest<HTMLElement>('[data-watch-budget]')?.dataset.watchBudget;
    if (!prefs || !action) return;
    const budget = watchBudgetFor(prefs.brand);
    const older = WATCH_PRESETS[WATCH_BRANDS[prefs.brand].preset].olderModels;
    if (action === 'older' && older) budget.maxTrackPoints = older.maxTrackPoints;
    refusedBudget.clear();
    save({ ...prefs, budget });
    showPrefs();
    compute();
  });

  typesBox.addEventListener('change', event => {
    const box = event.target as HTMLInputElement;
    const type = box.dataset.watchType;
    if (!prefs || !type) return;
    const excluded = new Set(prefs.excludeTypes);
    if (box.checked) excluded.delete(type);
    else excluded.add(type);
    save({ ...prefs, excludeTypes: [...excluded] });
    compute();
  });

  formatsBox.addEventListener('change', event => {
    const value = (event.target as HTMLInputElement).value as WatchFormat;
    if (!prefs || !WATCH_BRANDS[prefs.brand].formats.includes(value)) return;
    save({ ...prefs, format: value });
    showPrefs();
    formatsBox.querySelector<HTMLInputElement>('input:checked')?.focus();
    compute();
  });

  asciiBox.addEventListener('change', () => {
    if (!prefs) return;
    save({ ...prefs, asciiNames: asciiBox.checked });
    compute();
  });

  paceInput.addEventListener('change', () => {
    const value = Number(paceInput.value);
    // Kept only where the page has no pace of its own to start the field from.
    if (prefs && !host.paceKmh && usableWatchPace(value)) save({ ...prefs, paceKmh: value });
    compute();
  });

  result.addEventListener('click', event => {
    const which = (event.target as HTMLElement).closest<HTMLElement>('[data-watch-file]')?.dataset.watchFile;
    if (which === undefined) return;
    if (which === 'all') files.forEach(downloadWatchFile);
    else if (files[Number(which)]) downloadWatchFile(files[Number(which)]);
  });

  const close = (): void => {
    if (typeof dialog.close === 'function') dialog.close();
    else {
      dialog.removeAttribute('open');
      dialog.dispatchEvent(new Event('close'));
    }
  };
  byId<HTMLButtonElement>('watch-close').addEventListener('click', close);
  // A click on the backdrop lands on the dialog element itself, and so does one dragged across
  // its edge either way (the click goes to the common ancestor of press and release). Only a
  // press and a release that are both on the backdrop close it.
  let pressedOnBackdrop = false;
  let releasedOnBackdrop = false;
  dialog.addEventListener('mousedown', event => {
    pressedOnBackdrop = event.target === dialog;
    releasedOnBackdrop = false;
  });
  dialog.addEventListener('mouseup', event => {
    releasedOnBackdrop = event.target === dialog;
  });
  dialog.addEventListener('click', event => {
    if (event.target === dialog && pressedOnBackdrop && releasedOnBackdrop) close();
    pressedOnBackdrop = false;
    releasedOnBackdrop = false;
  });
  // `showModal` closes on Esc itself; this covers a browser without it.
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape' && typeof dialog.showModal !== 'function') close();
  });
  dialog.addEventListener('close', () => {
    files = [];
    result.innerHTML = '';
    if (returnFocus?.isConnected) returnFocus.focus();
    returnFocus = null;
  });
  byId<HTMLFormElement>('watch-form').addEventListener('submit', event => event.preventDefault());

  const open = (options: WatchExportOpenOptions = {}): void => {
    returnFocus = options.returnFocus ?? (document.activeElement as HTMLElement | null);
    trail = host.trail();
    plan = host.plan?.() ?? null;
    prefs = host.prefs();
    refusedBudget.clear();
    typesKey = '';
    fillRangeControls(options.dayIndex);
    const pagePace = host.paceKmh?.();
    const startPace = pagePace ?? prefs?.paceKmh;
    paceInput.value = startPace !== undefined ? String(startPace) : '';
    startInput.value = localDateTimeValue(host.now?.() ?? new Date());
    showPrefs();
    compute();
    // jsdom (and a browser without <dialog>) has no showModal; the `open`
    // attribute shows it either way.
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    if (!prefs) brandSelect.focus();
  };

  return { open };
}
