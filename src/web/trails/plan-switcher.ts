/**
 * The plan page's Plans menu (#400): the trail's named plans, and New,
 * Duplicate and Delete. Renaming is the header's name field, as it always was.
 *
 * Which plan is active, and the others, live in `plan-state`; this module only
 * changes them and then starts the page again on the active plan
 * (`plan-reload.ts`). Before any change the page's own document is stored
 * whole (an edit still inside its save debounce, or a fresh plan never saved)
 * and handed to the sync arm, so what the list showed is what is kept.
 *
 * Every name is the hiker's (or the phone's, or a shared plan's author's), so
 * the list is built with `textContent`, never HTML.
 */

import type { PlanDocument } from '@lib/plan-types';
import { PLAN_LIMITS } from '@lib/plan-types';
import { duplicatePlan, newPlan, type PlanCreateOptions } from '@lib/plan-editor';
import { canAddPlan, copyPlanName, newPlanName, planLabel, sortPlans } from '@lib/plan-list';
import { activatePlan, addPlan, loadOtherPlans, removePlan } from './plan-state';
import { planPage } from './plan-reload';

export interface PlanSwitcherHost {
  /** The id plans are stored under. */
  trailId: string;
  /** What an unnamed plan is listed as (a phone mints its plans unnamed): the trail's name. */
  fallbackName: string;
  /** The name a new plan starts from, numbered when taken: "My Heysen plan". */
  newPlanBase: string;
  /** The document on the page, as it stands. */
  current(): PlanDocument;
  /**
   * Store the page's document now — an edit still inside the save debounce,
   * or a fresh plan nobody saved yet — and let the sync arm send it. Settles
   * once the document is stored and any request for it has landed or failed.
   */
  persist(): Promise<void>;
  /**
   * The change is about to be made: store any edit made while `persist`
   * waited, then save nothing more (the reload's `pagehide` included) — the
   * page's edits belong to the plan it was on, not the one about to be active.
   */
  leave(): void;
  /** The change was refused: the page carries on and saves again. */
  resume(): void;
  /** Ask before deleting (the browser's `confirm`; a test answers it). */
  confirm(message: string): boolean;
  /** uuid source for a new plan's id (tests pass a predictable one). */
  idFactory?: PlanCreateOptions['idFactory'];
}

export interface PlanSwitcherController {
  /** Re-read the list (another tab, or the sync arm, changed the others). */
  refresh(): void;
}

const NO_OP: PlanSwitcherController = { refresh() {} };

/** Mount the Plans menu at `#plan-switcher`, or remove it when the page has none. */
export function initPlanSwitcher(host: PlanSwitcherHost): PlanSwitcherController {
  const root = document.getElementById('plan-switcher') as HTMLDetailsElement | null;
  const summary = document.getElementById('plan-switcher-summary');
  const list = document.getElementById('plan-switcher-list');
  const newBtn = document.getElementById('plan-new') as HTMLButtonElement | null;
  const duplicateBtn = document.getElementById('plan-duplicate') as HTMLButtonElement | null;
  const deleteBtn = document.getElementById('plan-delete') as HTMLButtonElement | null;
  const note = document.getElementById('plan-switcher-note');
  if (!root || !list) return NO_OP;

  /** One change at a time: the page is about to reload. */
  let busy = false;

  /** The page's plan first-class, the others as stored; in list order. */
  function plans(): PlanDocument[] {
    const current = host.current();
    const others = loadOtherPlans(host.trailId).filter(plan => plan.id !== current.id);
    return sortPlans([current, ...others], host.fallbackName);
  }

  function setNote(text: string): void {
    if (!note) return;
    note.hidden = text === '';
    note.textContent = text;
  }

  function render(): void {
    const all = plans();
    const currentId = host.current().id;
    if (summary) summary.textContent = all.length > 1 ? `Plans (${all.length})` : 'Plans';
    list!.replaceChildren(
      ...all.map(plan => {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'plan-export-item plan-switcher-item';
        button.dataset.planId = plan.id;
        button.textContent = planLabel(plan, host.fallbackName);
        if (plan.id === currentId) {
          button.setAttribute('aria-current', 'true');
          button.disabled = true;
          button.title = 'The plan on this page';
        }
        item.appendChild(button);
        return item;
      })
    );
    const room = canAddPlan(all.length);
    if (newBtn) newBtn.disabled = busy || !room;
    if (duplicateBtn) duplicateBtn.disabled = busy || !room;
    if (deleteBtn) deleteBtn.disabled = busy;
    if (!room) setNote(`A trail holds at most ${PLAN_LIMITS.plansPerTrailMax} plans: delete one to make another.`);
    else if (!busy) setNote('');
  }

  /** Store the page's plan, make the change, and start again on the active plan. */
  async function change(action: () => boolean, failure: string): Promise<void> {
    if (busy) return;
    busy = true;
    setNote('Saving…');
    render();
    try {
      await host.persist();
      host.leave();
      if (!action()) {
        host.resume();
        busy = false;
        setNote(failure);
        render();
        return;
      }
      planPage.reload();
    } catch {
      host.resume();
      busy = false;
      setNote(failure);
      render();
    }
  }

  function switchTo(id: string): void {
    if (busy) return;
    if (!loadOtherPlans(host.trailId).some(plan => plan.id === id)) {
      // Deleted on another device, and dropped by a read since the list was
      // drawn: there is nothing to open.
      render();
      setNote('That plan is no longer here: it was deleted on another device.');
      return;
    }
    void change(() => activatePlan(host.trailId, id), 'Could not open that plan: this browser would not store it.');
  }

  function makeNew(): void {
    const all = plans();
    if (!canAddPlan(all.length)) return;
    const current = host.current();
    const plan = newPlan(host.trailId, newPlanName(all, host.newPlanBase), current.direction, {
      idFactory: host.idFactory,
    });
    void change(() => addPlan(host.trailId, plan), 'Could not make a plan: this browser would not store it.');
  }

  function duplicate(): void {
    const all = plans();
    if (!canAddPlan(all.length)) return;
    const current = host.current();
    const copy = duplicatePlan(current, copyPlanName(all, current, host.fallbackName), {
      idFactory: host.idFactory,
    });
    void change(() => addPlan(host.trailId, copy), 'Could not copy the plan: this browser would not store it.');
  }

  function remove(): void {
    const current = host.current();
    const label = planLabel(current, host.fallbackName);
    const others = plans().length - 1;
    // An imported trail (`u_`) never syncs: its plans are in this browser only.
    const where = host.trailId.startsWith('u_') ? 'this browser' : 'every device it is synced to';
    const message =
      others > 0
        ? `Delete “${label}”? Its stops and dates go from ${where}.`
        : `Delete “${label}”? It is your only plan for this trail, so it goes from ${where} and the page starts a new, empty one.`;
    if (!host.confirm(message)) return;
    void change(() => {
      removePlan(host.trailId, current.id, true);
      return true;
    }, 'Could not delete the plan.');
  }

  list.addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-plan-id]');
    const id = button?.dataset.planId;
    if (!id || button.disabled) return;
    switchTo(id);
  });
  newBtn?.addEventListener('click', makeNew);
  duplicateBtn?.addEventListener('click', duplicate);
  deleteBtn?.addEventListener('click', remove);
  // Read again whenever it opens: the sync arm and other tabs change the list.
  root.addEventListener('toggle', () => {
    if (root.open) render();
  });

  render();
  return { refresh: render };
}

/** Take the menu off a page that has no plans of its own to switch (a shared plan). */
export function removePlanSwitcher(): void {
  document.getElementById('plan-switcher')?.remove();
}
