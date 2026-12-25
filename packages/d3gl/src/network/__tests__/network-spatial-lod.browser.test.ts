import { describe, it, expect } from "vitest";
import { network, type Network, type NetworkHit } from "../network.js";
import { buildGraph, type NetworkGraph } from "../graph.js";
import type { HoverHit } from "../../map/base-engine.js";
import { buildMortonTopology, findMortonCell, leavesUnder, lodCrowdingPasses, lodStylePasses, mortonRootBox, mortonTopologyBuilds } from "../lod.js";
import { queueFrames } from "./_frame-queue.js";
import { StreamProbe } from "./_stream-probe.js";

/**
 * `lod({ source: "spatial" })` (#343) through the engine: the worker rebuilds a Morton tree per streamed
 * frame — with its super-edge rows, so a streamed repaint gathers links without walking a leaf run (#433) —
 * and the engine adopts it; the main-thread backends rebuild it when positions change; a selected
 * aggregate is carried over to the same cell across rebuilds; the Canvas (retained Scene) path draws the
 * same frontier and links.
 */

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
}

/** Communities joined by random long-range links — a force layout spreads each community out. */
function webLike(n: number, seed = 5): NetworkGraph {
  const r = rng(seed);
  const src: number[] = [];
  const tgt: number[] = [];
  const size = 40;
  for (let i = 1; i < n; i++) {
    const base = i - (i % size);
    src.push(i); tgt.push(base + Math.floor(r() * (i - base)));
    if (r() < 0.6) { src.push(i); tgt.push(Math.floor(r() * n)); }
  }
  return buildGraph({ nodeCount: n, source: src, target: tgt });
}

/** A static spread of positions (no layout needed). */
function spread(n: number, seed = 3): Float32Array {
  const r = rng(seed);
  const pos = new Float32Array(2 * n);
  for (let i = 0; i < n; i++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * 180;
    pos[2 * i] = 200 + Math.cos(a) * d;
    pos[2 * i + 1] = 200 + Math.sin(a) * d;
  }
  return pos;
}

function makeHost(): HTMLDivElement {
  const host = document.createElement("div");
  host.style.width = "400px";
  host.style.height = "400px";
  document.body.appendChild(host);
  return host;
}

function makeNet(backend?: "canvas"): { net: Network; host: HTMLDivElement } {
  const host = makeHost();
  const net = network(host, backend ? { width: 400, height: 400, backend } : { width: 400, height: 400 });
  return { net, host };
}

/** Hover a grid of screen points until the pointer is over an aggregate glyph; its hit, or null. */
function findAggregate(net: Network, host: HTMLDivElement): HoverHit | null {
  let found: HoverHit | null = null;
  net.on("hover", (hit) => {
    const d = hit?.datum as NetworkHit | undefined;
    if (!found && hit && d && "aggregate" in d && d.aggregate && d.count > 2) found = hit;
  });
  const rect = host.getBoundingClientRect();
  for (let y = 20; y < 380 && !found; y += 7) {
    for (let x = 20; x < 380 && !found; x += 7) {
      host.dispatchEvent(new PointerEvent("pointermove", { clientX: rect.left + x, clientY: rect.top + y, bubbles: true, pointerId: 1 }));
    }
  }
  net.on("hover", null); // stop collecting
  return found;
}

/** Centroid of the members' current positions. */
function centroid(g: NetworkGraph, members: readonly (string | number)[]): [number, number] {
  let x = 0;
  let y = 0;
  for (const m of members) {
    const i = Number(m);
    x += g.positions[2 * i]!;
    y += g.positions[2 * i + 1]!;
  }
  return [x / members.length, y / members.length];
}

describe("lod({ source: 'spatial' }) (#343)", () => {
  it("adopts the worker's per-frame spatial tree, keeps the frontier bounded, and gathers its links from the worker's rows", async () => {
    const { net, host } = makeNet();
    await net.whenReady();
    const g = webLike(6000);
    net.data(g).style({ sizeMode: "screen", nodeRadius: 3 }).lod({ source: "spatial", maxAggregateRadius: 18 }).layout({ backend: "worker", iterations: 80, fit: true });
    await net.whenSettled();
    expect(net.lodSource).toBe("worker"); // the worker's tree: no main-thread build or geometry pass
    const glyphs = net.declutterStats?.glyphs ?? Infinity;
    expect(glyphs).toBeGreaterThan(0);
    expect(glyphs).toBeLessThan(1500); // bounded by the screen, not by how the layout spreads the graph

    // Links come from the super-edge rows the worker built with the tree (#433), which the settled tree carries.
    // At a new view the kept glyphs whose rows it cannot serve walk their leaves once; a held view then walks
    // nothing: every kept aggregate is answered from the memo.
    const first = net.superEdgeStats;
    expect(first).not.toBeNull();
    expect(first?.entries).toBeGreaterThan(0);
    net.setTransform({ k: 2, x: -100, y: -100 });
    net.setTransform({ k: 2, x: -100, y: -100 });
    const held = net.superEdgeStats;
    expect(held?.misses).toBe(0);
    expect(held?.visits).toBe(0);
    // Every kept glyph's row is answered from the memo, a kept leaf's too (#463): no kept leaf's row rebuilt, while
    // its links to other kept leaves are drawn as graph edges (#447) — at this zoom most kept glyphs are leaves.
    expect(held?.leafRows, "held view: kept-leaf rows rebuilt").toBe(0);
    expect((held?.hits ?? 0) + (held?.leafLinks ?? 0)).toBeGreaterThan(0);

    // Switching source after the run: the structural tree is built here; back to spatial re-adopts the worker's.
    net.lod({ source: "structure", maxAggregateRadius: 18 });
    await Promise.resolve();
    await Promise.resolve();
    expect(["main", "none"]).toContain(net.lodSource);
    net.lod({ source: "spatial", maxAggregateRadius: 18 });
    expect(net.lodSource).toBe("worker");
    net.destroy();
    host.remove();
  });

  it("carries selected aggregates over to the same cells at every tree the worker rebuilds", async () => {
    const host = makeHost();
    const net = new StreamProbe(host, { width: 400, height: 400 });
    await net.whenReady();
    const n = 3000;
    const g = webLike(n, 9);
    net.interactive({ selectable: true });
    // The tree each frame carries, rebuilt here from the frame's positions in the box the worker keeps across
    // rebuilds. The promise is per rebuild: a selected aggregate becomes the node for its cell in the next tree,
    // or is dropped when the cell emptied. Over a whole run it may move from cell to covering cell, any distance.
    let tree: ReturnType<typeof buildMortonTopology> | null = null;
    let selected: number[] = [];
    const seen: { got: number[]; want: number[]; wrongMembers: number[]; renumbered: boolean }[] = [];
    const frames = queueFrames(); // each tree is drawn as it lands, so the first one can be selected in
    net.onStreamed = () => {
      frames.flush();
      const prev = tree;
      const next = buildMortonTopology(g.positions, n, { box: mortonRootBox(g.positions, n, prev?.morton.box) });
      tree = next;
      if (!prev) {
        // The first tree: select aggregates spread over all its depths, whatever the view shows of them.
        const aggregates = Array.from({ length: next.size - n }, (_, o) => n + o).filter((a) => leavesUnder(next, a).length > 2);
        selected = aggregates.filter((_, i) => i % Math.ceil(aggregates.length / 30) === 0);
        net.select("nodes", selected);
        return;
      }
      const { box, level, code } = prev.morton;
      const carried = selected.map((a) => findMortonCell(next, box, level[a - n] ?? 0, code[a - n] ?? 0));
      const hits = net.selection();
      const got = hits.map((h) => Number(h.id)).sort((a, b) => a - b);
      const want = [...new Set(carried)].filter((a) => a >= 0).sort((a, b) => a - b);
      const wrongMembers = hits.filter((h) => String(h.members?.()) !== String(leavesUnder(next, Number(h.id)))).map((h) => Number(h.id));
      seen.push({ got, want, wrongMembers, renumbered: carried.some((a, i) => a >= 0 && a !== selected[i]) });
      selected = want;
    };
    try {
      net.data(g).style({ sizeMode: "screen", nodeRadius: 3 }).lod({ source: "spatial", maxAggregateRadius: 18 }).layout({ backend: "worker", iterations: 80 });
      await net.whenSettled();
      expect(net.lodSource).toBe("worker");
      seen.forEach(({ got, want, wrongMembers }, i) => {
        expect(got, `selected after rebuild ${i + 1} of ${seen.length}`).toEqual(want);
        expect(wrongMembers, `selected after rebuild ${i + 1} with members of another cell`).toEqual([]);
      });
      // Not vacuous: at least one rebuild gave a selected cell another id.
      expect(seen.some((s) => s.renumbered), `a cell renumbered in ${seen.length} rebuilds`).toBe(true);
    } finally {
      frames.restore();
      net.destroy();
      host.remove();
    }
  });

  it("rebuilds on the main thread when positions change, remapping a selected aggregate to its cell", async () => {
    const { net, host } = makeNet();
    await net.whenReady();
    const n = 4000;
    const g = webLike(n, 2);
    const pos = spread(n);
    net.interactive({ selectable: true, hover: true });
    net.data(g).style({ sizeMode: "screen", nodeRadius: 3 }).lod({ source: "spatial", maxAggregateRadius: 18 }).layout({ backend: "positions", positions: pos });
    net.setTransform({ k: 1, x: 0, y: 0 });
    expect(net.lodSource).toBe("spatial");
    const hit = findAggregate(net, host);
    expect(hit).not.toBeNull();
    if (!hit) return;
    net.select("nodes", [hit.id]);
    const members0 = [...(net.selection()[0]!.members?.() ?? [])].map(Number).sort((a, b) => a - b);
    // Nudge every node well inside its cell: the rebuilt tree has new ids, but the same cells.
    const nudged = pos.map((v) => v + 1e-3);
    net.layout({ backend: "positions", positions: nudged });
    const sel = net.selection();
    expect(sel.length).toBe(1);
    const members1 = [...(sel[0]!.members?.() ?? [])].map(Number).sort((a, b) => a - b);
    expect(members1).toEqual(members0);
    net.destroy();
    host.remove();
  });

  it("carries a selected aggregate over when a worker-streamed spatial tree gives way to a main-thread one", async () => {
    const { net, host } = makeNet();
    await net.whenReady();
    const n = 6000;
    const g = webLike(n, 6);
    net.interactive({ selectable: true, hover: true });
    net.data(g).style({ sizeMode: "screen", nodeRadius: 3 }).lod({ source: "spatial", maxAggregateRadius: 18 }).layout({ backend: "worker", iterations: 60, fit: true });
    await net.whenSettled();
    expect(net.lodSource).toBe("worker");
    const hit = findAggregate(net, host);
    expect(hit).not.toBeNull();
    if (!hit) return;
    net.select("nodes", [hit.id]);
    const members0 = new Set((net.selection()[0]!.members?.() ?? []).map(Number));
    expect(members0.size).toBeGreaterThan(2);
    // The layout handed back as caller positions, with the far half of it collapsed onto one point (the
    // extreme nodes stay, so the extent does too): the main thread rebuilds the spatial tree with far fewer
    // cells, so the ids after them shift, while the selected cell's own members stay where they were. (A
    // fresh root box may re-express the cell on a coarser or finer grid — the carried-over glyph's members
    // then contain, or are contained in, the selected ones.)
    const pos = g.positions.slice();
    const [cx0, cy0] = centroid(g, [...members0]);
    const extremes = new Set<number>();
    let far = 0;
    let span = 0;
    for (const pick of [(i: number) => pos[2 * i]!, (i: number) => -pos[2 * i]!, (i: number) => pos[2 * i + 1]!, (i: number) => -pos[2 * i + 1]!]) {
      let best = 0;
      for (let i = 1; i < n; i++) if (pick(i) > pick(best)) best = i;
      extremes.add(best);
    }
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(pos[2 * i]! - cx0, pos[2 * i + 1]! - cy0);
      if (d > span) { span = d; far = i; }
    }
    for (let i = 0; i < n; i++) {
      if (members0.has(i) || extremes.has(i) || Math.hypot(pos[2 * i]! - cx0, pos[2 * i + 1]! - cy0) < span / 2) continue;
      pos[2 * i] = pos[2 * far]!;
      pos[2 * i + 1] = pos[2 * far + 1]!;
    }
    net.layout({ backend: "positions", positions: pos });
    expect(net.lodSource).toBe("spatial");
    const sel = net.selection();
    expect(sel.length).toBe(1);
    const members1 = new Set((sel[0]!.members?.() ?? []).map(Number));
    const inner = members1.size <= members0.size ? members1 : members0;
    const outer = inner === members1 ? members0 : members1;
    for (const m of inner) expect(outer.has(m), `member ${m} of the carried-over cell`).toBe(true);
    // At most a level apart (a quarter or four times the area), not an unrelated ancestor holding both.
    expect(outer.size, `carried over to a cell of ${members1.size} nodes from one of ${members0.size}`).toBeLessThanOrEqual(8 * inner.size);
    net.destroy();
    host.remove();
  });

  it("a force drag refits the spatial tree per frame and rebuilds it once the nodes come to rest", async () => {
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
      const n = 3000;
      const g = webLike(n, 8);
      net.data(g).style({ sizeMode: "screen", nodeRadius: 6 }).lod({ source: "spatial", maxAggregateRadius: 18 }).layout({ backend: "force", iterations: 30 });
      // Node 0 at the centre of the view: grab whatever glyph sits over it.
      net.setTransform({ k: 1, x: 200 - g.positions[0]!, y: 200 - g.positions[1]! });
      net.interactive({ draggable: true });
      expect(net.lodSource).toBe("spatial");
      globalThis.requestAnimationFrame = (cb) => { queue.set(++id, cb); return id; };
      globalThis.cancelAnimationFrame = (i) => void queue.delete(i);
      const r = host.getBoundingClientRect();
      const [x0, y0] = [200, 200];
      const ev = (type: string, x: number, y: number): boolean =>
        (type === "pointerdown" ? host : window).dispatchEvent(new PointerEvent(type, { clientX: r.left + x, clientY: r.top + y, bubbles: true, button: 0, pointerId: 1 }));
      ev("pointerdown", x0, y0);
      ev("pointermove", x0 + 25, y0 + 15);
      const builds0 = mortonTopologyBuilds;
      const styles0 = lodStylePasses;
      const crowd0 = lodCrowdingPasses;
      const before = [g.positions[4]!, g.positions[5]!];
      step(20);
      expect(g.positions[4] !== before[0] || g.positions[5] !== before[1], "the drag's reheat never ticked the layout").toBe(true);
      expect(mortonTopologyBuilds - builds0, "spatial trees built during the drag frames").toBe(0);
      expect(lodStylePasses - styles0, "style passes during the drag frames").toBe(0);
      expect(lodCrowdingPasses - crowd0, "crowding passes during the drag frames (#426)").toBe(0);
      // Release: the cool-down tail still only refits; its last frame rebuilds the tree once.
      ev("pointerup", x0 + 25, y0 + 15);
      step(95);
      expect(queue.size, "the force drag's rAF loop did not stop after its tail").toBe(0);
      expect(mortonTopologyBuilds - builds0, "one rebuild once the nodes came to rest").toBe(1);
      expect(lodStylePasses - styles0).toBe(1);
      expect(lodCrowdingPasses - crowd0, "one crowding pass with the rebuild").toBe(1);
    } finally {
      globalThis.requestAnimationFrame = realRaf;
      globalThis.cancelAnimationFrame = realCaf;
      net.destroy();
      host.remove();
    }
  });

  it("keeps a main-thread spatial tree following a settled worker's reheat after a source switch", async () => {
    const { net, host } = makeNet();
    try {
      await net.whenReady();
      const n = 3000;
      const g = webLike(n, 10);
      // The worker streams the coarsening tree; the source switches to spatial once it has settled.
      net.data(g).style({ sizeMode: "screen", nodeRadius: 6 }).lod({ maxAggregateRadius: 18 }).layout({ backend: "worker", iterations: 40 });
      await net.whenSettled();
      net.lod({ source: "spatial", maxAggregateRadius: 18 });
      for (let i = 0; i < 100 && net.lodSource !== "spatial"; i++) await new Promise((r) => setTimeout(r, 10));
      expect(net.lodSource).toBe("spatial"); // built on the main thread: the worker streams the other kind
      net.setTransform({ k: 1, x: 200 - g.positions[0]!, y: 200 - g.positions[1]! });
      net.interactive({ draggable: true });
      // Hold a node: the worker reheats and streams frames; each moves every node, so the tree is rebuilt.
      const builds0 = mortonTopologyBuilds;
      const r = host.getBoundingClientRect();
      host.dispatchEvent(new PointerEvent("pointerdown", { clientX: r.left + 200, clientY: r.top + 200, bubbles: true, button: 0, pointerId: 1 }));
      window.dispatchEvent(new PointerEvent("pointermove", { clientX: r.left + 230, clientY: r.top + 215, bubbles: true, button: 0, pointerId: 1 }));
      for (let i = 0; i < 200 && mortonTopologyBuilds === builds0; i++) await new Promise((res) => setTimeout(res, 10));
      expect(mortonTopologyBuilds, "the spatial tree was never rebuilt during the worker's reheat").toBeGreaterThan(builds0);
      window.dispatchEvent(new PointerEvent("pointerup", { clientX: r.left + 230, clientY: r.top + 215, bubbles: true, button: 0, pointerId: 1 }));
    } finally {
      net.destroy();
      host.remove();
    }
  });

  it("draws the spatial frontier and its lazily gathered links on the Canvas backend too", async () => {
    const { net, host } = makeNet("canvas");
    await net.whenReady();
    const n = 3000;
    const g = webLike(n, 4);
    net.data(g).style({ sizeMode: "screen", nodeRadius: 3 }).lod({ source: "spatial", maxAggregateRadius: 18 }).layout({ backend: "positions", positions: spread(n) });
    net.setTransform({ k: 1, x: 0, y: 0 });
    const svg = net.toSVG();
    const circles = (svg.match(/<circle/g) ?? []).length;
    expect(circles).toBeGreaterThan(0);
    expect(circles).toBeLessThan(n / 2);
    expect(svg).toMatch(/<path|<line/);
    expect(net.superEdgeStats).not.toBeNull();
    net.destroy();
    host.remove();
  });
});
