/**
 * Animation frames run by hand. The engine coalesces repaints to one per animation frame, so how many repaints
 * a real frame loop makes of a worker's stream depends on the machine: a test that needs each of them runs the
 * frames itself.
 */
export interface FrameQueue {
  /** Run the frames requested so far, at timestamp `time`. One they request waits for the next flush. */
  flush(time?: number): void;
  /** Put the browser's own frame loop back. Frames still queued never run. */
  restore(): void;
}

/** Make `requestAnimationFrame` queue its callbacks until {@link FrameQueue.flush}. Restore it in a `finally`. */
export function queueFrames(): FrameQueue {
  const realRaf = globalThis.requestAnimationFrame;
  const realCaf = globalThis.cancelAnimationFrame;
  const queue = new Map<number, FrameRequestCallback>();
  let id = 0;
  globalThis.requestAnimationFrame = (cb) => (queue.set(++id, cb), id);
  globalThis.cancelAnimationFrame = (i) => void queue.delete(i);
  return {
    flush(time = performance.now()) {
      const due = [...queue.values()];
      queue.clear();
      for (const cb of due) cb(time);
    },
    restore() {
      globalThis.requestAnimationFrame = realRaf;
      globalThis.cancelAnimationFrame = realCaf;
    },
  };
}
