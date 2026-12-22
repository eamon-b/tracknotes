/**
 * A time limit for one `fetch`, body included.
 *
 * React Native's Android HTTP client, which `fetch` uses, has no connect or
 * read timeout of its own: a request the network swallows (a phone walking out
 * of coverage, a captive portal) never settles, and whatever waits for it waits
 * until the app is restarted.
 */
export interface RequestDeadline {
  /** Pass to `fetch`: aborts at the deadline, and with the caller's signal. */
  signal: AbortSignal;
  /** `promise`, or a rejection as soon as the signal aborts, whichever is first. */
  race: <T>(promise: Promise<T>) => Promise<T>;
  /** Stop the clock; call in a `finally`. */
  clear: () => void;
}

/** Start the clock: `ms` from now, or when `parent` aborts, the request is abandoned. */
export function startDeadline(ms: number, parent?: AbortSignal): RequestDeadline {
  const controller = new AbortController();
  let reason = 'Request aborted';
  const timer = setTimeout(() => {
    reason = `No answer in ${Math.round(ms / 1000)} s`;
    controller.abort();
  }, ms);
  const onParentAbort = () => controller.abort();
  if (parent?.aborted) controller.abort();
  else parent?.addEventListener('abort', onParentAbort);

  return {
    signal: controller.signal,
    race: (promise) =>
      new Promise((resolve, reject) => {
        const onAbort = () => reject(new Error(reason));
        if (controller.signal.aborted) onAbort();
        else controller.signal.addEventListener('abort', onAbort);
        promise.then(resolve, reject).finally(() => {
          controller.signal.removeEventListener('abort', onAbort);
        });
      }),
    clear: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onParentAbort);
    },
  };
}
