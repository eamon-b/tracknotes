/**
 * A trail's named plans, as a list (#400).
 *
 * A hiker may keep several plans for one trail — a fast and a slow version,
 * two start dates, a section hike beside the whole thing — and works on one of
 * them at a time, the *active* plan. Which one is active is a per-device choice
 * (the web keeps it in `localStorage`, the phone in SQLite), never part of the
 * synced `PlanDocument`: two devices may well be looking at different plans.
 *
 * Everything here is pure and platform-neutral, so the web page and the phone
 * name, order and pick plans the same way:
 *
 * - {@link sortPlans} — the order a switcher lists plans in.
 * - {@link planLabel} — what a plan is called in that list (a phone mints plans
 *   unnamed, so an empty name falls back to the trail's).
 * - {@link newPlanName} / {@link copyPlanName} — the names a new or a
 *   duplicated plan starts with, unique among the trail's plans.
 * - {@link nextActivePlan} — which plan becomes active when the active one is
 *   deleted.
 * - {@link canAddPlan} — the shared `PLAN_LIMITS.plansPerTrailMax`, which the
 *   server enforces too.
 *
 * The document itself is made by `@lib/plan-editor` (`newPlan`,
 * `duplicatePlan`, `setPlanName`).
 */

import type { PlanDocument } from './plan-types';
import { PLAN_LIMITS } from './plan-types';

/** The fields of a plan a list needs; a full `PlanDocument` is one. */
export type PlanListItem = Pick<PlanDocument, 'id' | 'name' | 'updatedAt'>;

/** What a plan is called in a list: its name, or `fallback` when it has none. */
export function planLabel(plan: Pick<PlanDocument, 'name'>, fallback: string): string {
  const name = plan.name.trim();
  return name || fallback;
}

/**
 * The order a switcher lists a trail's plans in: by name (case and accents
 * folded, numbers in number order, so "Plan 10" follows "Plan 9"), then by id,
 * so two plans of the same name keep one order on every device. Never by
 * `updatedAt`: a list that reshuffles on every edit is one the hiker has to
 * re-read before every tap. Returns a new array.
 */
export function sortPlans<T extends PlanListItem>(plans: readonly T[], fallback = ''): T[] {
  return [...plans].sort((a, b) => {
    const byName = planLabel(a, fallback).localeCompare(planLabel(b, fallback), undefined, {
      sensitivity: 'base',
      numeric: true,
    });
    if (byName !== 0) return byName;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function takenNames(plans: readonly Pick<PlanDocument, 'name'>[]): Set<string> {
  return new Set(plans.map(plan => plan.name.trim().toLowerCase()));
}

/** `base`, or `base N` for the smallest N from 2 that no plan is called yet. */
function firstFree(base: string, taken: Set<string>): string {
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** Trim and cap a base name so the " N" suffix still fits `PLAN_LIMITS.nameMax`. */
function fitBase(base: string): string {
  // Room for " 20" and then some: the list is capped at plansPerTrailMax.
  return base
    .trim()
    .slice(0, PLAN_LIMITS.nameMax - 4)
    .trim();
}

/**
 * The name a new, empty plan starts with: `base` ("My Heysen plan"), or
 * `base 2`, `base 3`… when the trail already has a plan of that name. Compared
 * without case or surrounding space, as a hiker reads a list.
 */
export function newPlanName(plans: readonly Pick<PlanDocument, 'name'>[], base: string): string {
  return firstFree(fitBase(base) || 'Plan', takenNames(plans));
}

/**
 * The name a duplicate of `source` starts with: "<name> (copy)", then
 * "<name> (copy) 2" and on while that is taken. An unnamed plan is copied as
 * "<fallback> (copy)".
 */
export function copyPlanName(
  plans: readonly Pick<PlanDocument, 'name'>[],
  source: Pick<PlanDocument, 'name'>,
  fallback: string
): string {
  const suffix = ' (copy)';
  const stem = planLabel(source, fallback)
    .slice(0, PLAN_LIMITS.nameMax - 4 - suffix.length)
    .trim();
  return firstFree(`${stem}${suffix}`, takenNames(plans));
}

/**
 * The plan to make active once `removedId` is gone: the most recently edited
 * of the rest (what the hiker was last working on), or null when it was the
 * only one. Ties go to the earlier in {@link sortPlans} order.
 */
export function nextActivePlan<T extends PlanListItem>(plans: readonly T[], removedId: string): T | null {
  let best: T | null = null;
  for (const plan of sortPlans(plans)) {
    if (plan.id === removedId) continue;
    if (best === null || Date.parse(plan.updatedAt) > Date.parse(best.updatedAt)) best = plan;
  }
  return best;
}

/** Whether a trail holding `count` live plans may take another. */
export function canAddPlan(count: number): boolean {
  return count < PLAN_LIMITS.plansPerTrailMax;
}
