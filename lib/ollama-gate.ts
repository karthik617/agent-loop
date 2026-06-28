/**
 * Global serialization for every local Ollama call (Phase 18).
 *
 * On a CPU-only box Ollama time-slices concurrent requests, so each one runs
 * SLOWER the more pile up at once. That contention is exactly what used to push
 * the Voice organ past its timeout and leave the canned template as the final
 * word (the Phase-15 starvation). Running one model call at a time, at full CPU
 * speed, is faster per call and means nothing times out spuriously.
 *
 * The hot path is pure (no LLM), so serialization never touches the world's
 * liveness — narration, decisions, dialogue and pitches simply land in order, a
 * little behind. We've traded latency (10–50s a line is fine) for lines that are
 * always real and never canned.
 *
 * Usage: wrap the awaited model call — `await withOllama(() => ollama.generate(...))`.
 * Apply any per-call timeout INSIDE the thunk so it measures generation time, not
 * the time spent waiting in the queue.
 */

let tail: Promise<unknown> = Promise.resolve();
let outstanding = 0;
let served = 0;

const noop = () => {};

/** Run `fn` after every previously-queued call has settled. Serial, FIFO, fair. */
export function withOllama<T>(fn: () => Promise<T>): Promise<T> {
  outstanding += 1;
  // run regardless of whether the previous call resolved or rejected
  const run = tail.then(fn, fn) as Promise<T>;
  // keep the chain alive even if this call throws (a rejection must not poison the queue)
  tail = run.then(noop, noop);
  return run.finally(() => {
    outstanding -= 1;
    served += 1;
  });
}

/** How many model calls are queued or in flight right now (for worker logging). */
export function ollamaOutstanding(): number {
  return outstanding;
}

/** Total calls completed since boot (for worker logging). */
export function ollamaServed(): number {
  return served;
}
