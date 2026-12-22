import { startDeadline } from '../request-deadline';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const never = () => new Promise<never>(() => {});

describe('startDeadline', () => {
  it('rejects a request that never answers, and aborts it', async () => {
    const deadline = startDeadline(30_000);
    const outcome = expect(deadline.race(never())).rejects.toThrow('No answer in 30 s');
    await jest.advanceTimersByTimeAsync(30_000);
    await outcome;
    expect(deadline.signal.aborted).toBe(true);
  });

  it('follows the caller’s own abort', async () => {
    const parent = new AbortController();
    const deadline = startDeadline(30_000, parent.signal);
    const outcome = expect(deadline.race(never())).rejects.toThrow('Request aborted');
    parent.abort();
    await outcome;
  });

  it('passes an answer through, and leaves no timer once cleared', async () => {
    const deadline = startDeadline(30_000);
    await expect(deadline.race(Promise.resolve(7))).resolves.toBe(7);
    deadline.clear();
    expect(jest.getTimerCount()).toBe(0);
  });
});
