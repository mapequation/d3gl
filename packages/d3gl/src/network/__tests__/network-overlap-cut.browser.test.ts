import { describe, it, expect } from "vitest";
import { network, type Network, type NetworkLODOptions } from "../network.js";
import { buildGraph, type NetworkGraph } from "../graph.js";
import type { ModuleNode } from "../modules.js";
import { lodCrowdingPasses, lodPositionPasses } from "../lod.js";

/**
 * #426 through the engine: with LOD on, a graph whose glyphs do not overlap at the fit view draws every
 * node as a leaf — on every tree kind (spatial, structure, modules) and on the main-thread and worker
 * paths — while the same nodes packed into overlapping clumps still aggregate. `declutterStats.glyphs` is
 * the cut before declutter, so it equals the node count exactly when the cut drew no aggregate.
 */

const SIZE = 400;
const RADIUS = 2;

function makeNet(): { net: Network; host: HTMLDivElement } {
  const host = document.createElement("div");
  host.style.width = `${SIZE}px`;
  host.style.height = `${SIZE}px`;
  document.body.appendChild(host);
  return { net: network(host, { width: SIZE, height: SIZE }), host };
}

/** A ring (so the coarsening tree has edges to match) of `n` nodes. */
function ring(n: number): NetworkGraph {
  const source = Array.from({ length: n }, (_, i) => i);
  const target = Array.from({ length: n }, (_, i) => (i + 1) % n);
  return buildGraph({ nodeCount: n, source, target });
}

/** `side × side` lattice positions, `pitch` apart. */
function lattice(side: number, pitch: number): Float32Array {
  const pos = new Float32Array(2 * side * side);
  for (let i = 0; i < side * side; i++) {
    pos[2 * i] = (i % side) * pitch;
    pos[2 * i + 1] = Math.floor(i / side) * pitch;
  }
  return pos;
}

/** The transform that frames the positions' box into 85% of the view. */
function frame(pos: Float32Array): { k: number; x: number; y: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < pos.length; i += 2) {
    const x = pos[i] ?? 0, y = pos[i + 1] ?? 0;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const k = (0.85 * SIZE) / Math.max(x1 - x0, y1 - y0, 1e-6);
  return { k, x: SIZE / 2 - (k * (x0 + x1)) / 2, y: SIZE / 2 - (k * (y0 + y1)) / 2 };
}

/** Pairs of glyphs (screen radius `RADIUS`) that overlap at zoom `k`. */
function overlaps(pos: Float32Array, k: number): number {
  let n = 0;
  for (let i = 0; i < pos.length; i += 2) {
    for (let j = i + 2; j < pos.length; j += 2) {
      if (Math.hypot((pos[i] ?? 0) - (pos[j] ?? 0), (pos[i + 1] ?? 0) - (pos[j + 1] ?? 0)) * k < 2 * RADIUS) n++;
    }
  }
  return n;
}

/** The node among the first `n` whose nearest neighbour is farthest away: a cut draws it as a leaf first. */
function mostIsolated(pos: Float32Array, n: number): number {
  let best = 0, far = -1;
  for (let i = 0; i < n; i++) {
    let near = Infinity;
    for (let j = 0; j < pos.length / 2; j++) {
      if (j !== i) near = Math.min(near, Math.hypot((pos[2 * i] ?? 0) - (pos[2 * j] ?? 0), (pos[2 * i + 1] ?? 0) - (pos[2 * j + 1] ?? 0)));
    }
    if (near > far) { far = near; best = i; }
  }
  return best;
}

/** One module per `w × h` patch of a `side × side` lattice. */
function patches(side: number, w: number, h: number): ModuleNode[] {
  const per = Math.ceil(side / w);
  const rank = new Map<number, number>();
  return Array.from({ length: side * side }, (_, id) => {
    const m = Math.floor(Math.floor(id / side) / h) * per + Math.floor((id % side) / w);
    const r = (rank.get(m) ?? 0) + 1;
    rank.set(m, r);
    return { id, path: [m + 1, r] };
  });
}

describe("LOD aggregates only where glyphs would overlap (#426)", () => {
  const SIDE = 24; // 576 nodes, like the 552-node Navigator graph
  const cases: { name: string; lod: NetworkLODOptions; modules?: boolean }[] = [
    { name: "spatial", lod: { source: "spatial", maxAggregateRadius: 18 } },
    { name: "structure", lod: { source: "structure", maxAggregateRadius: 18 } },
    { name: "modules", lod: { maxAggregateRadius: 18 }, modules: true },
  ];
  for (const c of cases) {
    it(`a spread graph opens to every leaf at the fit view, a clumped one stays aggregated (${c.name}, main thread)`, async () => {
      const { net, host } = makeNet();
      try {
        await net.whenReady();
        const g = ring(SIDE * SIDE);
        const spread = lattice(SIDE, 10);
        const modules = patches(SIDE, 6, 4);
        net.data(g, c.modules ? { modules } : undefined).style({ sizeMode: "screen", nodeRadius: RADIUS }).lod(c.lod);
        net.layout({ backend: "positions", positions: spread });
        const t = frame(spread);
        expect(overlaps(spread, t.k), "precondition: no two glyphs overlap at the fit view").toBe(0);
        net.setTransform(t);
        expect(net.declutterStats?.glyphs, "every node drawn as a leaf").toBe(g.nodeCount);

        // The same nodes in overlapping clumps, one per 6 × 4 patch (a module's members for the module tree):
        // aggregates return.
        const clumped = new Float32Array(spread.length);
        for (let i = 0; i < g.nodeCount; i++) {
          const m = (modules[i]?.path[0] ?? 1) - 1;
          clumped[2 * i] = (m % 6) * 60 + (spread[2 * i] ?? 0) * 0.02;
          clumped[2 * i + 1] = Math.floor(m / 6) * 60 + (spread[2 * i + 1] ?? 0) * 0.02;
        }
        net.layout({ backend: "positions", positions: clumped });
        net.setTransform(frame(clumped));
        expect(net.declutterStats?.glyphs ?? Infinity).toBeLessThan(g.nodeCount / 2);
      } finally {
        net.destroy();
        host.remove();
      }
    });
  }

  it("the worker's per-frame spatial tree carries the crowding: a spread layout opens to every leaf", async () => {
    const { net, host } = makeNet();
    try {
      await net.whenReady();
      const n = 300;
      const g = buildGraph({ nodeCount: n, source: [], target: [] }); // edge-less: repulsion spreads it evenly
      net.data(g).style({ sizeMode: "screen", nodeRadius: RADIUS }).lod({ source: "spatial", maxAggregateRadius: 18 });
      net.layout({ backend: "worker", iterations: 120 });
      await net.whenSettled();
      expect(net.lodSource).toBe("worker"); // the worker's tree and its crowding, no main-thread pass
      const t = frame(g.positions);
      expect(overlaps(g.positions, t.k), "precondition: no two glyphs overlap at the fit view").toBe(0);
      net.setTransform(t);
      expect(net.declutterStats?.glyphs).toBe(n);
    } finally {
      net.destroy();
      host.remove();
    }
  });

  // The `force` backend's drag reheats the whole layout on the main thread, frame by frame: the crowding is
  // held through it (an O(tree) pass, like the style) and recomputed once where the nodes come to rest — for
  // every tree kind, not only a spatial one (network-spatial-lod.browser.test.ts pins that one).
  for (const kind of ["structure", "modules"] as const) {
    it(`a force drag holds a ${kind} tree's crowding per frame and recomputes it once the nodes come to rest`, async () => {
      const realRaf = globalThis.requestAnimationFrame;
      const realCaf = globalThis.cancelAnimationFrame;
      const queue = new Map<number, FrameRequestCallback>();
      let id = 0;
      const step = (frames: number): void => {
        for (let f = 0; f < frames; f++) {
          const due = [...queue.values()];
          queue.clear();
          for (const cb of due) cb(performance.now());
        }
      };
      const { net, host } = makeNet();
      try {
        await net.whenReady();
        const n = 1200;
        const g = ring(n);
        const modules: ModuleNode[] = Array.from({ length: n }, (_, i) => ({ id: i, path: [Math.floor(i / 40) + 1, (i % 40) + 1] }));
        const lod: NetworkLODOptions = kind === "structure" ? { source: "structure", maxAggregateRadius: 18 } : { maxAggregateRadius: 18 };
        net.data(g, kind === "modules" ? { modules } : undefined).style({ sizeMode: "screen", nodeRadius: 3 }).lod(lod).layout({ backend: "force", nested: false, iterations: 30 }); // a flat force drag (nested by default, #566)
        expect(net.lodSource).toBe(kind === "structure" ? "main" : "modules"); // a main-thread tree of this kind
        net.setTransform({ k: 1, x: SIZE / 2 - (g.positions[0] ?? 0), y: SIZE / 2 - (g.positions[1] ?? 0) });
        net.interactive({ draggable: true });
        globalThis.requestAnimationFrame = (cb) => { queue.set(++id, cb); return id; };
        globalThis.cancelAnimationFrame = (i) => void queue.delete(i);
        const r = host.getBoundingClientRect();
        const c = SIZE / 2;
        const ev = (type: string, x: number, y: number): boolean =>
          (type === "pointerdown" ? host : window).dispatchEvent(new PointerEvent(type, { clientX: r.left + x, clientY: r.top + y, bubbles: true, button: 0, pointerId: 1 }));
        ev("pointerdown", c, c);
        ev("pointermove", c + 25, c + 15);
        const crowd0 = lodCrowdingPasses;
        const before = [g.positions[600], g.positions[601]];
        step(20);
        expect(g.positions[600] !== before[0] || g.positions[601] !== before[1], "the drag's reheat never moved the rest of the graph").toBe(true);
        expect(lodCrowdingPasses - crowd0, "crowding passes during the drag frames").toBe(0);
        ev("pointerup", c + 25, c + 15);
        step(95);
        expect(queue.size, "the force drag's rAF loop did not stop after its tail").toBe(0);
        expect(lodCrowdingPasses - crowd0, "one crowding pass once the nodes came to rest").toBe(1);
      } finally {
        globalThis.requestAnimationFrame = realRaf;
        globalThis.cancelAnimationFrame = realCaf;
        net.destroy();
        host.remove();
      }
    });
  }

  // The same drag on a streaming backend (#565): the layout reheats off the main thread, but a tree the main
  // thread built — a module tree, or a structural one turned on after the layout settled — is drawn, so its
  // crowding is held through the reheat — the release included, since the re-cool still streams — and recomputed
  // on the frame that shows the nodes at rest. Its positions are refit per streamed frame, except a structural
  // tree's under a worker layout: that O(tree) pass per frame is the worker's when LOD is on at the launch.
  for (const backend of ["worker", "gpu"] as const) for (const source of ["modules", "structure"] as const) {
    const lod: NetworkLODOptions = { source, maxAggregateRadius: 18 };
    const nodeRadius = source === "modules" ? 0.5 : RADIUS;
    /** A settled layout with a main-thread tree, and a pointer on a node drawn on its own, in the first half of
     *  the ring (`ev`'s `d`: px it moved along both axes). */
    const settledDraggable = async (net: Network, host: HTMLDivElement): Promise<{ g: NetworkGraph; ev: (type: string, d: number) => void }> => {
      await net.whenReady();
      const n = 600;
      const g = ring(n);
      const modules: ModuleNode[] = Array.from({ length: n }, (_, i) => ({ id: i, path: [Math.floor(i / 40) + 1, (i % 40) + 1] }));
      net.data(g, { modules }).style({ sizeMode: "screen", nodeRadius });
      if (source === "modules") net.lod(lod);
      net.layout({ backend, nested: false, iterations: 200 });
      await net.whenSettled();
      expect(net.layoutTransport === "gpu", "precondition: the backend under test runs").toBe(backend === "gpu");
      const t = frame(g.positions);
      net.setTransform(t);
      if (source === "structure") await freshTree(net);
      expect(net.lodSource).toBe(source === "modules" ? "modules" : "main");
      net.interactive({ draggable: true });
      const r = host.getBoundingClientRect();
      const at = mostIsolated(g.positions, n / 2);
      const x = r.left + t.k * (g.positions[2 * at] ?? 0) + t.x;
      const y = r.top + t.k * (g.positions[2 * at + 1] ?? 0) + t.y;
      const ev = (type: string, d: number): void =>
        void (type === "pointerdown" ? host : window).dispatchEvent(new PointerEvent(type, { clientX: x + d, clientY: y + d, bubbles: true, button: 0, pointerId: 1 }));
      return { g, ev };
    };
    /** Turn LOD off and on: the tree is computed anew where the nodes are. Returns the glyphs its cut draws. */
    const freshTree = async (net: Network): Promise<number> => {
      net.lod(false).lod(lod);
      await new Promise((r) => setTimeout(r, 0)); // a structural tree is built at the end of the call chain
      return net.declutterStats?.glyphs ?? NaN;
    };
    /** Wait until the reheat has moved a node that is not held on five polls: several streamed frames. */
    const reheated = async (g: NetworkGraph): Promise<void> => {
      let last = g.positions[600];
      for (let i = 0, moves = 0; moves < 5; i++) {
        expect(i, "the drag's reheat never moved the rest of the graph").toBeLessThan(200);
        await new Promise((r) => setTimeout(r, 50));
        if (g.positions[600] !== last) moves++;
        last = g.positions[600];
      }
    };

    it(`a ${backend} drag holds a main-thread ${source} tree's crowding while its reheat streams and recomputes it once at rest`, async () => {
      const { net, host } = makeNet();
      try {
        const { g, ev } = await settledDraggable(net, host);
        const opened = net.declutterStats?.glyphs ?? NaN;
        const crowd0 = lodCrowdingPasses;
        const refit0 = lodPositionPasses;
        ev("pointerdown", 0);
        ev("pointermove", 6);
        await reheated(g);
        expect(lodCrowdingPasses - crowd0, "crowding passes while the reheat streams").toBe(0);
        const refits = lodPositionPasses - refit0;
        if (backend === "worker" && source === "structure") expect(refits, "full position passes while the reheat streams").toBe(0);
        else expect(refits, "the tree follows the nodes while the reheat streams").toBeGreaterThan(2);
        expect(net.declutterStats?.glyphs ?? NaN, "the aggregates the view opened stay open").toBeGreaterThan(0.9 * opened);
        ev("pointerup", 6);
        expect(lodCrowdingPasses - crowd0, "no crowding pass at the release: the re-cool still streams").toBe(0);
        // At rest: the pass has run, and the nodes stand still after it (a loaded machine streams with long gaps).
        let last = g.positions.slice();
        for (let i = 0, still = 0; i < 200 && still < 6; i++) {
          await new Promise((r) => setTimeout(r, 50));
          still = lodCrowdingPasses > crowd0 && g.positions.every((v, j) => v === last[j]) ? still + 1 : 0;
          last = g.positions.slice();
        }
        expect(lodCrowdingPasses - crowd0, "one crowding pass once the nodes came to rest").toBe(1);
        const rested = net.declutterStats?.glyphs;
        expect(rested, "the cut of a tree computed where the nodes rest").toBe(await freshTree(net));
        // A style change refreshes the drawn tree too: larger glyphs have less room.
        net.style({ nodeRadius: 4 * RADIUS });
        const restyled = net.declutterStats?.glyphs;
        expect(restyled).not.toBe(rested);
        expect(restyled, "the cut of a tree computed with the new style").toBe(await freshTree(net));
      } finally {
        net.destroy();
        host.remove();
      }
    });

    it(`stopLayout() during a ${backend} drag's reheat recomputes a main-thread ${source} tree's crowding where the nodes stopped`, async () => {
      const { net, host } = makeNet();
      try {
        const { g, ev } = await settledDraggable(net, host);
        ev("pointerdown", 0);
        ev("pointermove", 6);
        await reheated(g);
        const crowd0 = lodCrowdingPasses;
        net.stopLayout();
        expect(lodCrowdingPasses - crowd0, "one crowding pass where the nodes stopped").toBe(1);
        ev("pointerup", 6);
      } finally {
        net.destroy();
        host.remove();
      }
    });
  }

  // A position transition holds every tree's crowding per frame (asserted in network-transition-perf); a
  // stopLayout() mid-ease leaves the nodes between two layouts, so the crowding must follow them there — once,
  // for a structure or module tree too, not only for the spatial tree it rebuilds.
  for (const kind of ["structure", "modules"] as const) {
    it(`stopLayout() mid-transition recomputes a ${kind} tree's crowding where the nodes stopped`, async () => {
      const { net, host } = makeNet();
      try {
        await net.whenReady();
        const g = ring(SIDE * SIDE);
        const spread = lattice(SIDE, 10);
        const modules = patches(SIDE, 6, 4);
        // Every patch squeezed towards one point: its members overlap at the spread layout's fit view.
        const clumped = new Float32Array(spread.length);
        for (let i = 0; i < g.nodeCount; i++) {
          const m = (modules[i]?.path[0] ?? 1) - 1;
          clumped[2 * i] = (m % 6) * 60 + (spread[2 * i] ?? 0) * 0.02;
          clumped[2 * i + 1] = Math.floor(m / 6) * 60 + (spread[2 * i + 1] ?? 0) * 0.02;
        }
        const lod: NetworkLODOptions = kind === "structure" ? { source: "structure", maxAggregateRadius: 18 } : { maxAggregateRadius: 18 };
        net.data(g, kind === "modules" ? { modules } : undefined).style({ sizeMode: "screen", nodeRadius: RADIUS }).lod(lod);
        net.layout({ backend: "positions", positions: spread });
        expect(net.lodSource).toBe(kind === "structure" ? "main" : "modules");
        const t = frame(spread);
        net.setTransform(t);
        expect(net.declutterStats?.glyphs, "precondition: the spread layout opens to every leaf").toBe(g.nodeCount);

        net.layout({ backend: "positions", positions: clumped, transition: 1000 });
        const crowd0 = lodCrowdingPasses;
        await new Promise((r) => setTimeout(r, 650)); // well into the ease: the nodes crowd each other
        expect(lodCrowdingPasses - crowd0, "no crowding pass on a transition frame").toBe(0);
        net.stopLayout();
        expect(lodCrowdingPasses - crowd0, "one crowding pass where the nodes stopped").toBe(1);
        net.setTransform(t);
        const stopped = net.declutterStats?.glyphs ?? NaN;
        // The same positions laid out directly: the cut the stopped tree must draw.
        const at = g.positions.slice();
        expect(overlaps(at, t.k), "non-vacuous: the stopped nodes overlap at this view").toBeGreaterThan(0);
        net.layout({ backend: "positions", positions: at });
        net.setTransform(t);
        expect(stopped).toBe(net.declutterStats?.glyphs);
        expect(stopped).toBeLessThan(g.nodeCount);
      } finally {
        net.destroy();
        host.remove();
      }
    });
  }

  it("a structure tree streamed by the worker opens to every leaf once the spread layout settles", async () => {
    const { net, host } = makeNet();
    try {
      await net.whenReady();
      const g = ring(300);
      net.data(g).style({ sizeMode: "screen", nodeRadius: RADIUS }).lod({ source: "structure", maxAggregateRadius: 18 });
      net.layout({ backend: "worker", iterations: 120 });
      await net.whenSettled();
      expect(net.lodSource).toBe("worker");
      const t = frame(g.positions);
      expect(overlaps(g.positions, t.k), "precondition: no two glyphs overlap at the fit view").toBe(0);
      net.setTransform(t);
      expect(net.declutterStats?.glyphs).toBe(300);
    } finally {
      net.destroy();
      host.remove();
    }
  });

  it("a structure stream takes a new style: the worker's next settled frame computes the crowding with it", async () => {
    // Settled, a style change's crowding is computed on the main thread. A drag then reheats the worker: its
    // streamed frames carry no crowding (the footprint rule alone while it runs), and its re-cool's settled
    // frame writes it again, with the sizing it was last sent: the style change must have reached it.
    const { net, host } = makeNet();
    try {
      await net.whenReady();
      const g = ring(300);
      net.data(g).style({ sizeMode: "screen", nodeRadius: 60 }).lod({ source: "structure", maxAggregateRadius: 18 });
      net.layout({ backend: "worker", iterations: 300 });
      await net.whenSettled();
      expect(net.lodSource).toBe("worker");
      const t = frame(g.positions);
      net.setTransform(t);
      const big = net.declutterStats?.glyphs ?? NaN;
      expect(big, "60 px glyphs overlap everywhere: aggregates").toBeLessThan(100);
      net.style({ sizeMode: "screen", nodeRadius: 0.5 });
      net.setTransform(t);
      expect(net.declutterStats?.glyphs ?? NaN, "half-pixel glyphs clear: every node").toBeGreaterThan(2 * big);
      // Grab node 0 (a leaf now) and hold it: the worker reheats and streams frames while it is held.
      net.interactive({ draggable: true });
      const r = host.getBoundingClientRect();
      const ev = (type: string, x: number, y: number): boolean =>
        (type === "pointerdown" ? host : window).dispatchEvent(new PointerEvent(type, { clientX: r.left + x, clientY: r.top + y, bubbles: true, button: 0, pointerId: 1 }));
      const x = t.k * (g.positions[0] ?? 0) + t.x;
      const y = t.k * (g.positions[1] ?? 0) + t.y;
      const before = [g.positions[300], g.positions[301]];
      ev("pointerdown", x, y);
      ev("pointermove", x + 3, y + 3);
      await new Promise((res) => setTimeout(res, 500));
      const moved = g.positions[300] !== before[0] || g.positions[301] !== before[1];
      ev("pointerup", x + 3, y + 3);
      expect(moved, "precondition: the drag reheated the worker").toBe(true);
      // The re-cool comes to rest: the positions stop changing once the worker has posted its settled frame.
      let last = Array.from(g.positions);
      for (let i = 0; i < 100; i++) {
        await new Promise((res) => setTimeout(res, 100));
        const now = Array.from(g.positions);
        if (now.every((v, j) => v === last[j])) break;
        last = now;
      }
      net.setTransform(t);
      const settled = net.declutterStats?.glyphs ?? NaN;
      expect(settled, "the worker's settled frame computes the crowding with the half-pixel glyphs").toBeGreaterThan(2 * big);
    } finally {
      net.stopLayout();
      net.destroy();
      host.remove();
    }
  });
});
