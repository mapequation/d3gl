import { describe, it, expect, beforeAll } from "vitest";
import type { LayerSpec } from "../../map/base-engine.js";
import { Network } from "../network.js";
import { buildGraph, type NetworkGraph } from "../graph.js";
import { perfBudget, perfN } from "../../__tests__/perf-budget.js";
import { perfHost } from "../../__tests__/engine-sweep.js";

/**
 * ENGINE-level per-frame guard for a **Canvas / SVG** network rebuild (#360, docs/agents/performance.md).
 *
 * Every vector rebuild (each position frame, each re-cut) registers the network's Scene layers: seven with
 * LOD off, five with LOD on. Handing the backend all layers and repainting after each one repeats the
 * O(drawn nodes + edges) paint once per layer still to come. A rebuild must hand its layers over once and
 * paint once. It must also have the backend let go of the old layers first: until the push the backend is what
 * keeps them alive, so building beside them holds two whole scenes in memory.
 *
 * The trigger is a position frame on the public engine (`layout({ backend: "positions" })`, new positions each
 * time), in three states: LOD off, LOD on (the aggregate cut), and LOD on with every leaf in view (`expandPx`
 * ≈ 0), so the reduction cannot shrink the drawn set. Signatures (deterministic, any N): exactly one
 * `setLayers` with layers and one `render` reach the backend per frame, and the backend holds no drawable
 * whenever a layer is built. The wall-clock ceiling is set between the two
 * columns below for the full drawn sets, so a return to per-layer pushes fails it there; for the aggregate cut
 * only the counts tell them apart.
 *
 * MEASURED (local headless Chromium, load average 25-54; 20k nodes / 40k links, median frame, two runs each):
 *                        a push + paint per layer   one push, one paint
 *   canvas LOD off              448-459 ms               105-107 ms
 *   canvas LOD on                80-82 ms                 59-60 ms
 *   canvas, all leaves          372-386 ms               126-131 ms
 *   svg    LOD off             984-1038 ms               183-190 ms
 *   svg    LOD on               271-275 ms                80-86 ms
 *   svg,   all leaves           717-738 ms               215-216 ms
 */
const W = 640;
const H = 400;
const FRAMES = 4;
const SETUP_MS = perfBudget(120_000);

/** Counts what a rebuild asks of the live backend, through the engine's protected accessor. */
class PushProbe extends Network {
  pushes = 0;
  paints = 0;
  /** Drawables the backend holds: those of its last `setLayers`. */
  drawn = 0;
  /** Layers built, and those built while the backend still held drawables. */
  built = 0;
  builtBesideOld = 0;
  protected override installLayer<D>(spec: LayerSpec<D>): void {
    this.built++;
    if (this.drawn > 0) this.builtBesideOld++;
    super.installLayer(spec);
  }
  watch(): void {
    const backend = this.backend();
    if (!backend) throw new Error("no live backend");
    const setLayers = backend.setLayers.bind(backend);
    const render = backend.render.bind(backend);
    backend.setLayers = (layers) => {
      if (layers.length > 0) this.pushes++; // an empty list only releases the old layers
      this.drawn = layers.reduce((sum, l) => sum + l.drawables.length, 0);
      setLayers(layers);
    };
    backend.render = () => {
      this.paints++;
      render();
    };
  }
}

/** A square grid of `n` nodes with two links per node: a binary tree (the hierarchy LOD cuts) + the row chain. */
function fixture(n: number): { graph: NetworkGraph; positions: Float32Array } {
  const cols = Math.max(1, Math.round(Math.sqrt(n)));
  const positions = new Float32Array(n * 2);
  const source = new Int32Array(2 * (n - 1));
  const target = new Int32Array(2 * (n - 1));
  for (let i = 0; i < n; i++) {
    positions[i * 2] = ((i % cols) * W) / cols;
    positions[i * 2 + 1] = (Math.floor(i / cols) * H) / cols;
    if (i === 0) continue;
    source[i - 1] = i;
    target[i - 1] = Math.floor(i / 2);
    source[n - 2 + i] = i;
    target[n - 2 + i] = i - 1;
  }
  return { graph: buildGraph({ nodeCount: n, source, target, directed: false }), positions };
}

interface Leg {
  pushes: number;
  paints: number;
  drawn: number;
  built: number;
  builtBesideOld: number;
  medianMs: number;
}

const BACKENDS = [
  { backend: "canvas", n: perfN(20_000, { max: 40_000 }) },
  { backend: "svg", n: perfN(20_000, { max: 40_000 }) },
] as const;
const STATES = ["LOD off", "LOD on", "LOD on, all leaves"] as const;

const results = new Map<string, Leg>();

beforeAll(async () => {
  for (const { backend, n } of BACKENDS) {
    const net = new PushProbe(perfHost(W, H), { width: W, height: H, backend });
    await net.whenReady();
    const { graph, positions } = fixture(n);
    net.data(graph).style({ nodeRadius: 1 }).layout({ backend: "positions", positions });
    net.watch();
    for (const state of STATES) {
      if (state === "LOD on") net.lod({ declutter: true, maxAggregateRadius: 24 });
      if (state === "LOD on, all leaves") net.lod({ declutter: false, expandPx: 1e-6 });
      net.layout({ backend: "positions", positions }); // settle the state change outside the counted frames
      net.pushes = net.paints = net.built = net.builtBesideOld = 0;
      const times: number[] = [];
      for (let f = 1; f <= FRAMES; f++) {
        const moved = positions.map((v) => v + f * 0.25);
        const t0 = performance.now();
        net.layout({ backend: "positions", positions: moved });
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      results.set(`${backend} ${state}`, {
        pushes: net.pushes,
        paints: net.paints,
        drawn: net.drawn,
        built: net.built,
        builtBesideOld: net.builtBesideOld,
        medianMs: times[FRAMES >> 1] ?? NaN,
      });
    }
    net.destroy();
  }
}, SETUP_MS);

describe("network() Canvas/SVG rebuild hands its Scene over once (#360)", () => {
  for (const { backend, n } of BACKENDS) {
    for (const state of STATES) {
      it(`${backend}, ${state} (N=${n.toLocaleString()}): one push and one paint per position frame`, () => {
        const r = results.get(`${backend} ${state}`);        if (!r) throw new Error("the frames did not run");
        // Non-vacuity: a frame draws glyphs, and without the aggregate cut at least every node and tree link.
        expect(r.drawn).toBeGreaterThan(state === "LOD on" ? 0 : 2 * (n - 1));
        expect(r.built).toBeGreaterThanOrEqual(FRAMES * 5);
        expect(r.builtBesideOld, "layers built while the backend held the old ones").toBe(0);
        expect(r.pushes, "setLayers calls with layers over the frames").toBe(FRAMES);
        expect(r.paints, "render calls over the frames").toBe(FRAMES);
        const ceiling = perfBudget(100 + ((backend === "canvas" ? 200 : 500) * n) / 20_000);
        expect(r.medianMs, `${backend} ${state}: ${r.drawn} drawables, median ${r.medianMs.toFixed(1)} ms`).toBeLessThan(ceiling);
      });
    }
  }
});
