/**
 * Redrawing the planner without losing the hiker's place in it.
 *
 * Every edit re-renders the lists by replacing their markup, which costs two
 * things a hiker notices when nothing guards them:
 *
 * - **The click.** A field's `change` fires on the mousedown that leaves it.
 *   Redrawing there removes the button under the pointer before the mouse is
 *   up, so no `click` ever happens: type a number of days, press "Suggest
 *   plans", and nothing. {@link createRedrawGuard} holds a redraw asked for
 *   while the mouse is down (or while Tab is moving the focus) until that is over.
 * - **The focus.** Replacing the focused button drops the focus to `<body>`, so
 *   a keyboard starts again from the top of the page after every edit.
 *   {@link keepFocus} puts it back on the control that took the old one's place.
 */

/** A press held longer than this redraws anyway: a mouseup the page never saw must not freeze it. */
const HELD_MS = 1000;

export interface RedrawGuard {
  /** Run `draw` now, or once the click or focus move under way is over (once, however often it is asked for). */
  run(draw: () => void): void;
}

export function createRedrawGuard(doc: Document): RedrawGuard {
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Set<() => void>();

  const settle = (): void => {
    clearTimeout(timer);
    busy = false;
    const draws = [...pending];
    pending.clear();
    for (const draw of draws) draw();
  };
  const hold = (ms: number): void => {
    clearTimeout(timer);
    busy = true;
    timer = setTimeout(settle, ms);
  };

  doc.addEventListener('mousedown', () => hold(HELD_MS), true);
  // The click follows its mouseup in the same task. Its handler must find the
  // page free to redraw, and anything still held is drawn just after it.
  doc.addEventListener(
    'mouseup',
    () => {
      if (!busy) return;
      hold(0);
      busy = false;
    },
    true
  );
  // Tab: the change fires, then the browser moves the focus, in one task.
  doc.addEventListener(
    'keydown',
    event => {
      if (event.key === 'Tab') hold(0);
    },
    true
  );

  return {
    run(draw) {
      if (busy) {
        pending.add(draw);
        return;
      }
      pending.delete(draw);
      draw();
    },
  };
}

/** Which row or card of the list a control is in, and which control of it: the same before and after a redraw. */
function controlKey(el: Element, container: Element): string {
  const own = el as HTMLElement;
  const parts = [
    own.tagName,
    own.id || own.classList[0] || '',
    // Not every `data-` attribute: `data-alt-take` says what the next press
    // does, so it changes with the press that caused the redraw.
    own.dataset.nd ?? own.dataset.ndAction ?? own.dataset.nightsDelta ?? '',
    own instanceof HTMLInputElement && own.type === 'radio' ? own.value : '',
  ];
  for (let node: HTMLElement | null = own; node && node !== container; node = node.parentElement) {
    const { id, km, dayIndex, alternate, ndOption, range, optionId } = node.dataset;
    const place = id ?? km ?? dayIndex ?? alternate ?? ndOption ?? range ?? optionId;
    if (place !== undefined) parts.push(place);
  }
  return parts.join('|');
}

const FOCUSABLE = 'button, input, select, a[href], summary, [tabindex="0"]';

/** Run `draw`, then return the focus to the control that replaced the focused one in `container`. */
export function keepFocus(container: HTMLElement | null, draw: () => void): void {
  const active = document.activeElement;
  if (!container || !active || active === container || !container.contains(active)) {
    draw();
    return;
  }
  const key = controlKey(active, container);
  const caret = active instanceof HTMLInputElement && active.type === 'text' ? active.selectionStart : null;
  draw();
  if (active.isConnected) return;
  let target = [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].find(el => controlKey(el, container) === key);
  // The last press used the button up (one night left): its neighbour, not the top of the page.
  if (target?.matches(':disabled')) {
    target = target.parentElement?.querySelector<HTMLElement>(':is(button, input):not(:disabled)') ?? target;
  }
  target?.focus({ preventScroll: true });
  if (caret !== null && target instanceof HTMLInputElement) target.setSelectionRange(caret, caret);
}
