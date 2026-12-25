import { vi } from "vitest";

/**
 * Animation frames run by hand. The engine coalesces repaints to one per animation frame, so how many repaints
 * a real frame loop makes of a stream or of a burst of input depends on the machine: a test that counts, times or
 * needs each of them runs the frames itself.
 */
export interface FrameQueue {
  /** Run the frames requested so far, at timestamp `time`. One they request waits for the next flush. */
  flush: (time?: number) => void;
  /** How many frames are requested and not run yet: 0 once a frame loop has stopped. */
  pending: () => number;
  /** Put the browser's own frame loop back. Frames still queued never run. */
  restore: () => void;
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
    pending: () => queue.size,
    restore() {
      globalThis.requestAnimationFrame = realRaf;
      globalThis.cancelAnimationFrame = realCaf;
    },
  };
}

/**
 * Frames stepped by hand on a virtual clock, so each transition frame's progress is known exactly and every frame is
 * seen, however fast the machine paints.
 */
export interface FrameStepper {
  /** Advance the clock by `ms` and run the queued frames. */
  step: (ms: number) => void;
  /** Put the browser's own frame loop and clock back. */
  restore: () => void;
}

/** {@link queueFrames} with `performance.now` standing at 0 until {@link FrameStepper.step} advances it. Restore it in a `finally`. */
export function stepFrames(): FrameStepper {
  const frames = queueFrames();
  let clock = 0;
  const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
  return {
    step(ms) {
      clock += ms;
      frames.flush(clock);
    },
    restore() {
      now.mockRestore();
      frames.restore();
    },
  };
}
