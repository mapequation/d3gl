import { describe, it, expect } from "vitest";
import { buildLODTree, computeLODGeometry, cut, declutterFrontier, visibleWorldRect, ancestorAwareSelected, type LODTree, type LODTransform } from "../lod.js";
import { multilevelSeed } from "../coarsen.js";
import { superEdges, frontierCircles } from "../glyphs.js";
import { buildGraph } from "../graph.js";
import { dimOthers } from "../../map/selection-dim.js";

/**
 * Per-frame regression guard for the #162 highlight on the LOD node lane (docs/agents/performance.md).
 *
 * The dim/recolour itself is now applied in the GPU shader from per-instance columns + uniforms (a hover
 * is a uniform change — the browser test `network-interactive` proves hover issues no geometry re-emit).
 * What the LOD emit still does per frame is compute the per-instance `selected` flag over the **visible
 * frontier** — the *same* ancestor-aware walk this test exercises (`ancestorAwareSelected`), plus a
 * frontier-sized alpha pass here standing in for the per-instance flag build. This test reconstructs that
 * per-frame shape (like `lod-perf.bench.test.ts`) with a selection active and asserts:
 *   1. **Signature — O(visible), not O(N):** the keep predicate runs exactly `frontier.length` (nodes) +
 *      `ids.length` (links) times per frame; the frontier stays a small fraction of N; and the
 *      ancestor-aware walk steps stay O(frontier·depth), not O(N).
 *   2. **Frame budget:** each frame's cut → super-edges → circles → flag pass stays under a generous
 *      wall-clock ceiling at scale, catching an order-of-magnitude regression without flakiness.
 *
 * N is held at 100k (a few seconds to build) — the 1M empirical timing is the env-gated `lod-perf.bench`.
 */
const W = 1280;
const H = 800;

function seededClusteredTree(n: number): { tree: LODTree; centroid: [number, number]; baseK: number } {
  let s = 7 >>> 0;
  const rng = (): number => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const source: number[] = [];
  const target: number[] = [];
  for (let i = 0; i < n; i++) {
    source.push(i, i);
    target.push((i + 1) % n, (i + 1 + Math.floor(rng() * (n - 2))) % n);
  }
  const g = buildGraph({ nodeCount: n, source, target });
  // The unsolved multilevel seed (coarsenIterations 0): every coarse node's leaves stay inside its own
  // disc, the spatially coherent layout this guard needs for a small frontier. A solved or refined
  // layout of this random-chord graph is not coherent with its coarsening tree (the frontier at fit
  // view is ~0.9 N — with the viewport-scaled seed this fixture used to take as well, once refined).
  multilevelSeed(g, { width: 2000, height: 2000, coarsenIterations: 0 });
  const tree = buildLODTree(g, {});
  computeLODGeometry(tree, g, new Float32Array(n).fill(4));
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = g.positions[i * 2]!, y = g.positions[i * 2 + 1]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const baseK = 0.9 * Math.min(W / (maxX - minX), H / (maxY - minY));
  return { tree, centroid: [(minX + maxX) / 2, (minY + maxY) / 2], baseK };
}

const SE_STYLE = {
  linkStyle: "line" as const,
  directed: false,
  widthOf: () => 1,
  colorOf: () => [100, 110, 140, 200] as [number, number, number, number],
  bend: 0,
  arrowSize: 5,
  maxAggregateRadius: 26,
};
const FC_STYLE = { nodeFill: "#4878d0", aggregateFill: "#7f97c8", maxAggregateRadius: 26 };

/** Parent pointers from the children CSR (coarsening trees carry no `parent`) — the input the engine's
 *  ancestor-aware keep walks (built once, like `network.treeParent`). */
function parentOf(tree: LODTree): Int32Array {
  const parent = new Int32Array(tree.size).fill(-1);
  for (let g = 0; g < tree.size; g++) for (let p = tree.childOffset[g]!; p < tree.childOffset[g + 1]!; p++) parent[tree.children[p]!] = g;
  return parent;
}

/** One per-frame compute at transform `t` with the #162 dim applied for `sel`, mirroring `frontierLayers`
 *  exactly — including the **ancestor-aware** keep (a selected aggregate's children count). `steps` counts
 *  the ancestor-walk iterations so the test can bound them to O(frontier·depth), independent of N; `flags`
 *  keeps the walks' answers across the frames of one selection, as the engine does (#540). */
function frameWithDim(tree: LODTree, t: LODTransform, sel: Set<number>, parent: Int32Array, flags: Uint8Array): { frontier: number; links: number; nodeKeepCalls: number; linkKeepCalls: number; steps: number } {
  const raw = cut(tree, t, W, H, { expandPx: 48, maxAggregateRadius: 26 });
  const frontier = declutterFrontier(tree, raw, t, W, H, { screenSized: false, k: t.k, maxAggregateRadius: 26 });
  const view = visibleWorldRect(t, W, H);
  const { lines, ids } = superEdges(tree, frontier, SE_STYLE, view);
  const circles = frontierCircles(tree, frontier, FC_STYLE);

  // Ancestor-aware "is selected", as the engine reads it per emit (counts its walk steps).
  let steps = 0;
  const isSel = ancestorAwareSelected(parent, (g) => { steps++; return sel.has(g); }, flags);
  // The dim, exactly as frontierLayers applies it (others-opacity 0.3, kept = ancestor-aware selection):
  let nodeKeepCalls = 0;
  let linkKeepCalls = 0;
  dimOthers(circles.colors, frontier.length, 0.3, (k) => { nodeKeepCalls++; return isSel(frontier[k]!); });
  dimOthers(circles.borderColors, frontier.length, 0.3, (k) => isSel(frontier[k]!));
  dimOthers(lines?.colors, ids.length, 0.3, (k) => {
    linkKeepCalls++;
    const pair = ids[k]!;
    const src = Math.floor(pair / tree.size);
    return isSel(src) || isSel(pair - src * tree.size); // undirected: either endpoint
  });
  return { frontier: frontier.length, links: ids.length, nodeKeepCalls, linkKeepCalls, steps };
}

describe("#162 others-dim per-frame cost (LOD node lane)", () => {
  it("dims over the visible frontier only — O(visible), not O(N) — and holds a frame budget over a zoom sweep", () => {
    const N = 100_000;
    const { tree, centroid, baseK } = seededClusteredTree(N);
    const parent = parentOf(tree); // O(tree size) once — not per frame (like network.treeParent)

    // A selection of a handful of nodes (the dim's kept set stays this small regardless of N).
    const sel = new Set<number>([0, 1, 2, 3, 4]);

    // A zoom-in sweep: progressively magnify toward the centroid (the realistic interaction).
    const frames: { k: number }[] = [1, 2, 4, 8, 16, 32].map((m) => ({ k: baseK * m }));
    let maxFrontier = 0;
    let worstMs = 0;
    for (let i = 0; i < frames.length; i++) {
      const k = frames[i]!.k;
      const t: LODTransform = { k, x: W / 2 - centroid[0] * k, y: H / 2 - centroid[1] * k };
      // Warm + timed: take the min of a few runs to shed scheduler noise.
      let best = Infinity;
      let r = { frontier: 0, links: 0, nodeKeepCalls: 0, linkKeepCalls: 0, steps: 0 };
      const flags = new Uint8Array(tree.size);
      let firstSteps = 0;
      for (let rep = 0; rep < 3; rep++) {
        const t0 = performance.now();
        r = frameWithDim(tree, t, sel, parent, flags);
        best = Math.min(best, performance.now() - t0);
        if (rep === 0) firstSteps = r.steps;
      }
      // Signature: the keep predicate runs once per VISIBLE instance, never N times.
      expect(r.nodeKeepCalls).toBe(r.frontier);
      expect(r.linkKeepCalls).toBe(r.links);
      // Ancestor-aware walk (#162) is depth-bounded per frontier/link node, never O(N): the total walk
      // steps stay proportional to the visible work × tree depth, with memo + path-compression collapsing
      // shared chains. (`nodeKeepCalls + 2·linkKeepCalls` is the number of isSel() applications this frame.)
      const applications = r.nodeKeepCalls + 2 * r.linkKeepCalls;
      expect(firstSteps).toBeGreaterThan(0);
      expect(firstSteps).toBeLessThanOrEqual(applications * (tree.levelCount + 2));
      // Walked once per selection: a later frame over the same glyphs reads the kept answers (#540).
      expect(r.steps).toBe(0);
      maxFrontier = Math.max(maxFrontier, r.frontier);
      worstMs = Math.max(worstMs, best);
    }

    // The frontier is a small fraction of N at every step (LOD culls + aggregates), so the dim — bounded
    // by the frontier — can never approach O(N). This is the core regression guard.
    expect(maxFrontier).toBeLessThan(N / 5);

    // Frame budget: the whole per-frame compute (cut + super-edges + circles + dim) is generous-ceiling
    // fast at 100k. 50ms is ~5–10× typical headroom — tight enough to catch an order-of-magnitude drop.
    expect(worstMs).toBeLessThan(50);
  });
});
