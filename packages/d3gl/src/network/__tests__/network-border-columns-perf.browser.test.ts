import { describe, it, expect, beforeAll } from "vitest";
import { Network, type NetworkOptions, type NetworkStyle } from "../network.js";
import { buildGraph, type NetworkGraph } from "../graph.js";
import { nodeColumnStats } from "../glyphs.js";
import { circleColumnStats } from "../../webgl/instanced.js";
import { perfBudget, perfN } from "../../__tests__/perf-budget.js";
import { GlBufferSpy, perfHost } from "../../__tests__/engine-sweep.js";

/**
 * ENGINE-level per-frame guard for #513 and #524: with LOD off, a position-only frame (a layout tick, a drag) must
 * not rebuild or re-upload the node layer's style columns: `radii`, `colors`, `borders` and `borderColors`, 4 B per
 * node each. They depend on the style only, so each is built once per style version (the radii and per-node colours
 * with the resolved style, the rest in the no-LOD style cache) and the renderer skips its upload while it is the
 * array it last wrote.
 *
 * One engine (a second WebGL engine after a large upload stalls `whenReady`, #287) through the real repaint
 * path: the positions move in place, then the engine's streamed-frame repaint ({@link FrameProbe.positionFrame},
 * what the worker transport triggers). Legs: one fill colour without a border, an absolute flow border with one
 * colour, a flow border shaded from each node's fill, and a node border shaded from each node's fill. Signatures,
 * all load-independent: no style column built and none written per position frame, and the frame's whole upload at
 * most the 8 B per node of centres. Then the other way: new node colours, a new flow border, or the app's own
 * radius array refilled in place and passed to `style()` again, re-upload once, and the frames after skip again.
 * The frame time is a generous ceiling only.
 */

const N = perfN(1_000_000, { max: 1_000_000 });
const W = 640;
const H = 400;
const FRAMES = 8;
// Measured (local headless Chromium, M-series laptop, host load ~60; median frame, absolute / shaded flow border /
// node border): at 600k, 6.9 / 9.5 / 11.5 ms with the border columns rebuilt and uploaded per frame (24 B per node
// uploaded), 1.4 / 0.7 / 1.4 ms without (16 B); at 1M, 3-5 / 3 / 3-7 ms (the per-frame rebuild did not finish the
// file within the runner's watchdog at ≥900k). One fill colour at 1M (#524, host load ~40): 4.8 ms with the radii and
// fill colours sent per frame (16 B), 0.8-1.3 ms without (8 B). Constant + linear ceiling, ~5-10× the measured
// value (docs/agents/performance.md).
const FRAME_MS = perfBudget(5 + (35 * N) / 1_000_000);
/** Centres (8 B) per node: all a position frame may upload. */
const FRAME_BYTES = 8 * N + 4096;
const SETUP_MS = perfBudget(120_000 + N / 5);

class FrameProbe extends Network {
  constructor(host: HTMLElement, opts: NetworkOptions) {
    super(host, opts);
  }
  /** One layout frame: the positions already moved in place, then the streamed-frame repaint, drawn now. */
  positionFrame(): void {
    this.scheduleLayoutRepaint();
    this.flushFrame();
  }
}

function fixture(n: number): { graph: NetworkGraph; flow: Float32Array } {
  const side = Math.ceil(Math.sqrt(n));
  const graph = buildGraph({ nodeCount: n, source: [], target: [], directed: false });
  for (let i = 0; i < n; i++) {
    graph.positions[2 * i] = (i % side) * 10;
    graph.positions[2 * i + 1] = Math.floor(i / side) * 10;
  }
  const flow = Float32Array.from({ length: n }, (_, i) => (1 + (i % 7)) / n);
  return { graph, flow };
}

/** Style columns built (single-colour fills, borders) and written to the GPU. */
interface Columns {
  fills: number;
  borders: number;
  writes: number;
}

interface Frames extends Columns {
  uploadedBytes: number;
  created: number;
  medianMs: number;
}

const NONE: Columns = { fills: 0, borders: 0, writes: 0 };

let flat: Frames, absolute: Frames, shaded: Frames, nodeBorder: Frames, afterRecolour: Frames, afterRadii: Frames;
let recolour: Columns, newFlowBorder: Columns, newFlat: Columns, refilledRadii: Columns;

beforeAll(async () => {
  const spy = new GlBufferSpy();
  try {
    const { graph, flow } = fixture(N);
    const net = new FrameProbe(perfHost(W, H), { width: W, height: H, backend: "webgl" });
    await net.whenReady();
    const fill = (i: number): string => (i % 2 ? "#4878d0" : "#ee854a");
    const base: NetworkStyle = { nodeRadius: 3, sizeMode: "screen", linkStyle: "none", nodeFill: fill };
    const scale = (v: number): number => Math.min(3, Math.sqrt(v * N));

    /** The columns `run` builds and writes. */
    const columnsOf = (run: () => void): Columns => {
      const { fills, borders } = nodeColumnStats;
      const { writes } = circleColumnStats;
      run();
      return { fills: nodeColumnStats.fills - fills, borders: nodeColumnStats.borders - borders, writes: circleColumnStats.writes - writes };
    };
    /** Move every node a little, in place, as a layout tick does. */
    const move = (frame: number): void => {
      const p = graph.positions;
      for (let i = 0; i < 2 * N; i++) p[i] = p[i]! + (frame % 2 ? 0.5 : -0.5);
    };
    const runFrames = (): Frames => {
      move(0);
      net.positionFrame(); // warm
      const mark = spy.mark();
      const times: number[] = [];
      const columns = columnsOf(() => {
        for (let f = 1; f <= FRAMES; f++) {
          move(f);
          const t0 = performance.now();
          net.positionFrame();
          times.push(performance.now() - t0);
        }
      });
      const d = spy.since(mark);
      times.sort((a, b) => a - b);
      return { ...columns, uploadedBytes: d.uploadedBytes / FRAMES, created: d.created, medianMs: times[FRAMES >> 1] ?? 0 };
    };
    const restyle = (style: NetworkStyle): Columns =>
      columnsOf(() => {
        net.style(style);
        net.positionFrame();
      });

    net.data(graph).style({ ...base, flowBorder: { flow, scale, color: "#333" } });
    absolute = runFrames();
    net.style({ ...base, flowBorder: { flow, scale } }); // no colour: each node's fill, darkened
    shaded = runFrames();
    net.style({ ...base, flowBorder: undefined, nodeBorder: { width: 1 } }); // the flow border off; no colour: each node's fill, darkened
    nodeBorder = runFrames();
    recolour = restyle({ ...base, nodeBorder: { width: 1 }, nodeFill: (i) => (i % 3 ? "#6acc64" : "#d65f5f") });
    afterRecolour = runFrames();
    newFlowBorder = restyle({ ...base, flowBorder: { flow, scale: (v) => Math.min(2, v * N), color: "#000" }, nodeBorder: undefined });
    net.style({ ...base, flowBorder: undefined, nodeFill: "#4878d0" });
    flat = runFrames();
    newFlat = restyle({ nodeFill: "#ee854a" });
    const radii = new Float32Array(N).fill(3); // the app's own array, used without a copy
    net.style({ nodeRadius: radii });
    net.positionFrame();
    radii.fill(2);
    refilledRadii = restyle({ nodeRadius: radii });
    afterRadii = runFrames();
    net.destroy();
  } finally {
    spy.restore();
  }
}, SETUP_MS);

describe(`network() LOD off: node style columns across position frames at N=${N.toLocaleString()} (#513, #524)`, () => {
  it("a position frame builds and uploads no style column, and uploads at most the centres", () => {
    const legs = [
      ["one fill colour", flat],
      ["absolute flow border", absolute],
      ["shaded flow border", shaded],
      ["node border", nodeBorder],
      ["node border after new colours", afterRecolour],
      ["the app's radius array", afterRadii],
    ] as const;
    for (const [name, leg] of legs) {
      const { fills, borders, writes } = leg;
      expect.soft({ fills, borders, writes }, `${name}: columns built and written`).toEqual(NONE);
      expect.soft(leg.uploadedBytes, `${name}: ${(leg.uploadedBytes / N).toFixed(1)} B per node per frame`).toBeLessThanOrEqual(FRAME_BYTES);
      expect.soft(leg.uploadedBytes, `${name}: the frame uploaded nothing (vacuous)`).toBeGreaterThan(0);
      expect.soft(leg.created, `${name}: GPU buffers created`).toBe(0);
    }
  });

  it("new node colours rebuild the shaded node border, and every column uploads once", () => {
    expect(recolour).toEqual({ fills: 0, borders: 1, writes: 4 });
  });

  it("a new flow border rebuilds the border columns, and every column uploads once", () => {
    expect(newFlowBorder).toEqual({ fills: 0, borders: 1, writes: 4 });
  });

  it("a new single fill colour rebuilds the fill column, and the radii and colours upload once", () => {
    expect(newFlat).toEqual({ fills: 1, borders: 0, writes: 2 });
  });

  it("the app's radius array refilled in place and passed to style() again uploads once", () => {
    expect(refilledRadii).toEqual({ fills: 1, borders: 0, writes: 2 });
  });

  it("a position frame stays within its frame budget", () => {
    for (const leg of [flat, absolute, shaded, nodeBorder]) expect(leg.medianMs).toBeLessThan(FRAME_MS);
  });
});
