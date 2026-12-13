/**
 * How the plan pages start again on another of the trail's plans (#400).
 *
 * Switching, making, duplicating and deleting a plan all change which plan is
 * active in `plan-state` and then reload the page, which boots on the new
 * active plan exactly as a fresh visit would: the map, the edit queue, the
 * sync arm's bookkeeping and every cache start clean, instead of each being
 * taught to change plans under itself.
 *
 * An object rather than a bare function so a test can replace `reload` (jsdom
 * cannot reload a page, and its `location` cannot be stubbed).
 */
export const planPage = {
  reload(): void {
    window.location.reload();
  },
};
