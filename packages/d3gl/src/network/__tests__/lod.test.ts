import { describe, it, expect } from "vitest";
import {
  buildLODTree,
  buildMortonLODTree,
  buildSpatialLODTree,
  computeLODGeometry,
  computeLODPositions,
  computeLODStyle,
  flattenHierarchyToTopology,
  lodTreeFromTopology,
  cut,
  declutterFrontier,
  makeDeclutterFrontierScratch,
  pickFrontier,
} from "../lod.js";
import { declutterScreen, declutterScratch } from "../../core/declutter.js";
import { buildHierarchy, multilevelSeed } from "../coarsen.js";
import { lodGeometryViews, lodGeometryByteLength, makeLODGeometry } from "../worker-protocol.js";
import { frontierCircles, superEdges } from "../glyphs.js";
import { buildGraph } from "../graph.js";

/**
 * Two strongly-bound pairs bridged weakly: heavy-edge matching pairs {0,1} and {2,3} into two
 * aggregates at level 1, joined by the bridge. `minNodes: 2` forces the one coarsening step (the
 * default stops at ≤ 8 nodes, so a tiny graph would otherwise stay single-level).
 */
function pairedGraph() {
  return buildGraph({ nodeCount: 4, source: [0, 2, 1], target: [1, 3, 2], weight: [2, 2, 1] });
}

describe("buildLODTree", () => {
  it("flattens the coarsening hierarchy into a leaves-first SoA tree with a children CSR", () => {
    const tree = buildLODTree(pairedGraph(), { minNodes: 2 });

    expect(tree.levelCount).toBe(2);
    expect(tree.leafCount).toBe(4);
    expect(tree.size).toBe(6); // 4 leaves + 2 aggregates
    expect(Array.from(tree.levelOffset)).toEqual([0, 4, 6]);
    // aggregate 4 = {0,1}, aggregate 5 = {2,3}
    expect(Array.from(tree.children.slice(tree.childOffset[4]!, tree.childOffset[5]!))).toEqual([0, 1]);
    expect(Array.from(tree.children.slice(tree.childOffset[5]!, tree.childOffset[6]!))).toEqual([2, 3]);
    // coarse same-level adjacency: the two aggregates are neighbours (the bridge between the pairs)
    expect(Array.from(tree.edgeNeighbors.slice(tree.edgeOffset[4]!, tree.edgeOffset[5]!))).toEqual([5]);
    expect(Array.from(tree.edgeNeighbors.slice(tree.edgeOffset[5]!, tree.edgeOffset[6]!))).toEqual([4]);
  });

  it("leaves a non-coarsenable graph single-level (every node is its own root)", () => {
    const tree = buildLODTree(buildGraph({ nodeCount: 3, source: [0], target: [1] }));
    expect(tree.levelCount).toBe(1);
    expect(tree.size).toBe(3);
    expect(tree.childOffset[tree.size]).toBe(0); // no children anywhere
  });
});

describe("computeLODGeometry", () => {
  it("gives each aggregate the centroid, summed count/weight, area-additive radius, and bounding extent", () => {
    const g = pairedGraph();
    g.positions.set([0, 0, 2, 0, 10, 0, 12, 0]); // nodes 0..3 on a line
    const tree = buildLODTree(g, { minNodes: 2 });
    // leaf radii all 4; default leafWeight = strength: edges (0,1,2),(2,3,2),(1,2,1) → [2,3,3,2]
    computeLODGeometry(tree, g, new Float32Array([4, 4, 4, 4]));

    // aggregate 4 = {0,1}
    expect(tree.cx[4]).toBeCloseTo(1);
    expect(tree.cy[4]).toBeCloseTo(0);
    expect(tree.count[4]).toBe(2);
    expect(tree.weight[4]).toBeCloseTo(5); // strength0 + strength1 = 2 + 3
    expect(tree.radius[4]).toBeCloseTo(Math.sqrt(32)); // √(4² + 4²) area-additive
    expect(tree.extent[4]).toBeCloseTo(1); // half the pair's span
    // aggregate 5 = {2,3}
    expect(tree.cx[5]).toBeCloseTo(11);
    expect(tree.count[5]).toBe(2);
    expect(tree.weight[5]).toBeCloseTo(5); // strength2 + strength3 = 3 + 2
  });

  it("sizes aggregates by the leaf scale on summed child value when a RadiusAggregate is given (flow-sized modules)", () => {
    const g = pairedGraph();
    g.positions.set([0, 0, 2, 0, 10, 0, 12, 0]);
    const tree = buildLODTree(g, { minNodes: 2 });
    // Leaf value (e.g. flow) per node; radiusOf is the leaf scale. Use identity so the numbers are
    // legible and clearly differ from the area-additive √Σr² fallback.
    const leafValue = new Float32Array([3, 4, 5, 12]);
    const radiusOf = (v: number): number => v;
    const leafRadii = new Float32Array([3, 4, 5, 12]); // = radiusOf(value) at the leaves
    computeLODGeometry(tree, g, leafRadii, undefined, undefined, undefined, { leafValue, radiusOf });

    // aggregate 4 = {0,1}: radiusOf(3 + 4) = 7 (NOT the area-additive √(3²+4²) = 5)
    expect(tree.radius[4]).toBeCloseTo(7);
    // aggregate 5 = {2,3}: radiusOf(5 + 12) = 17 (NOT √(5² + 12²) = 13)
    expect(tree.radius[5]).toBeCloseTo(17);

    // Without the RadiusAggregate, the same tree falls back to area-additive √Σr².
    computeLODGeometry(tree, g, leafRadii);
    expect(tree.radius[4]).toBeCloseTo(5);
    expect(tree.radius[5]).toBeCloseTo(13);
  });
});

describe("worker-LOD split (#103)", () => {
  const placed = () => {
    const g = pairedGraph();
    g.positions.set([0, 0, 2, 0, 10, 0, 12, 0]);
    return g;
  };

  it("flattenHierarchyToTopology reproduces buildLODTree's topology (worker builds the same tree)", () => {
    const g = placed();
    const main = buildLODTree(g, { minNodes: 2 });
    // The worker builds the same tree — including the flow-weighted super-edge CSR (it passes edges too).
    const topo = flattenHierarchyToTopology(buildHierarchy(g, { minNodes: 2 }), g.nodeCount, { source: g.source, target: g.target, weight: g.weight });

    expect(topo.size).toBe(main.size);
    expect(topo.leafCount).toBe(main.leafCount);
    expect(topo.levelCount).toBe(main.levelCount);
    expect(Array.from(topo.levelOffset)).toEqual(Array.from(main.levelOffset));
    expect(Array.from(topo.childOffset)).toEqual(Array.from(main.childOffset));
    expect(Array.from(topo.children)).toEqual(Array.from(main.children));
    expect(Array.from(topo.edgeOffset)).toEqual(Array.from(main.edgeOffset));
    expect(Array.from(topo.edgeNeighbors)).toEqual(Array.from(main.edgeNeighbors));
    expect(Array.from(topo.superEdgeOffset!)).toEqual(Array.from(main.superEdgeOffset!));
    expect(Array.from(topo.superEdgeFlow!)).toEqual(Array.from(main.superEdgeFlow!));
  });

  it("computeLODPositions + computeLODStyle equals the fused computeLODGeometry", () => {
    const g = placed();
    const radii = new Float32Array([4, 4, 4, 4]);

    const fused = buildLODTree(g, { minNodes: 2 });
    computeLODGeometry(fused, g, radii);

    const split = buildLODTree(g, { minNodes: 2 });
    computeLODPositions(split, g.positions); // the worker's per-frame pass
    computeLODStyle(split, radii, g.strength); // the main thread's once-per-style pass

    for (const k of ["cx", "cy", "extent", "radius", "count", "weight"] as const) {
      expect(Array.from(split[k])).toEqual(Array.from(fused[k]));
    }
  });

  it("lodTreeFromTopology binds cx/cy/extent to the provided (shared) geometry buffer", () => {
    const g = placed();
    const topo = flattenHierarchyToTopology(buildHierarchy(g, { minNodes: 2 }), g.nodeCount);
    const buffer = new ArrayBuffer(lodGeometryByteLength(topo.size));
    const views = lodGeometryViews(buffer, topo.size);
    const tree = lodTreeFromTopology(topo, views);

    expect(tree.cx).toBe(views.cx); // the tree reads the worker-written buffer with no copy
    expect(tree.cy).toBe(views.cy);
    expect(tree.extent).toBe(views.extent);

    // Writing geometry through the tree lands in the underlying buffer the worker shares.
    computeLODPositions(tree, g.positions);
    const cx = new Float32Array(buffer, 0, topo.size);
    expect(cx[0]).toBeCloseTo(0); // leaf 0 position
    expect(cx[4]).toBeCloseTo(1); // aggregate {0,1} centroid
  });

  it("lodGeometryViews packs [cx, cy, extent, clearZoom] contiguously", () => {
    const size = 6;
    const buffer = new ArrayBuffer(lodGeometryByteLength(size));
    expect(lodGeometryByteLength(size)).toBe(4 * size * 4);
    const { cx, cy, extent, clearZoom } = lodGeometryViews(buffer, size);
    expect(cx.length).toBe(size);
    expect(cy.byteOffset).toBe(size * 4);
    expect(extent.byteOffset).toBe(2 * size * 4);
    expect(clearZoom.byteOffset).toBe(3 * size * 4);
    // A fresh buffer reads as "no crowding yet" once made through makeLODGeometry (#426), never as 0.
    expect(Array.from(makeLODGeometry(new ArrayBuffer(lodGeometryByteLength(size)), size).clearZoom)).toEqual(new Array(size).fill(Infinity));
  });
});

describe("cut", () => {
  const treeOnLine = () => {
    const g = pairedGraph();
    g.positions.set([0, 0, 2, 0, 10, 0, 12, 0]);
    const tree = buildLODTree(g, { minNodes: 2 });
    computeLODGeometry(tree, g, new Float32Array([4, 4, 4, 4]));
    return tree;
  };

  it("draws aggregates when their on-screen footprint is small", () => {
    const tree = treeOnLine();
    // k = 1: each aggregate spans 2 world units → 2 px, well under the 48px expand threshold.
    const frontier = cut(tree, { k: 1, x: 0, y: 0 }, 200, 200);
    expect(Array.from(frontier).sort((a, b) => a - b)).toEqual([4, 5]); // both aggregates
  });

  it("expands aggregates into leaves once zoomed in past the threshold", () => {
    const tree = treeOnLine();
    // k = 100: footprint 200px ≥ 48 → expand. Viewport spans world x [0,16] (1600px / k), so all
    // four leaves (x = 0,2,10,12) stay in view.
    const frontier = cut(tree, { k: 100, x: 0, y: 0 }, 1600, 400, { expandPx: 48 });
    expect(Array.from(frontier).sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);
  });

  it("culls a subtree only once its whole drawn body misses the viewport", () => {
    const tree = treeOnLine(); // aggregate 4 at x=1, extent 1, draw radius √32 ≈ 5.66 → body ≈ [-5.66, 7.66]
    // Viewport world x = [10, 25]: aggregate 4's body (max ≈ 7.66) is fully left of it → culled.
    const frontier = cut(tree, { k: 1, x: -10, y: 0 }, 15, 200);
    expect(Array.from(frontier)).toEqual([5]);
  });

  it("keeps a node whose centre is off-screen while its draw radius still pokes in", () => {
    const tree = treeOnLine();
    // Viewport world x = [5, 20]: aggregate 4's centre (x=1) is off-screen, but its body (max ≈ 7.66)
    // overlaps → kept (no popping at the edge).
    const frontier = cut(tree, { k: 1, x: -5, y: 0 }, 15, 200);
    expect(Array.from(frontier).sort((a, b) => a - b)).toEqual([4, 5]);
  });
});

describe("cut bounds work to the visible set (#103 worker-LOD perf)", () => {
  // A clustered graph (ring backbone + deterministic chords) laid out by the real multilevel seed, so
  // the coarsening groups are spatially compact and the cut's spatial pruning applies — the property
  // that makes per-frame work ∝ visible rather than ∝ N. (Random positions would scatter each
  // aggregate's members and defeat pruning; the layout's whole job is to give the hierarchy locality.)
  function seededClusteredTree(n: number) {
    let s = 7 >>> 0;
    const rng = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    const source: number[] = [];
    const target: number[] = [];
    for (let i = 0; i < n; i++) {
      source.push(i);
      target.push((i + 1) % n);
      source.push(i);
      target.push((i + 1 + Math.floor(rng() * (n - 2))) % n);
    }
    const g = buildGraph({ nodeCount: n, source, target });
    multilevelSeed(g, { width: 2000, height: 2000 });
    const tree = buildLODTree(g, {});
    computeLODGeometry(tree, g, new Float32Array(n).fill(4));
    return { g, tree };
  }

  const W = 1200, H = 800;
  /** Bounds + a transform that frames the whole layout (90% of the viewport). */
  function wholeView(g: ReturnType<typeof seededClusteredTree>["g"], n: number) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = g.positions[i * 2]!, y = g.positions[i * 2 + 1]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const k = 0.9 * Math.min(W / (maxX - minX), H / (maxY - minY));
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    return { k, x: W / 2 - cx * k, y: H / 2 - cy * k };
  }

  it("expandPx is the detail knob: a coarser threshold draws fewer glyphs, collapsing toward the roots", () => {
    const N = 5000;
    const { g, tree } = seededClusteredTree(N);
    const view = wholeView(g, N);

    const fine = cut(tree, view, W, H, { expandPx: 4 }).length;
    const mid = cut(tree, view, W, H, { expandPx: 64 }).length;
    const coarse = cut(tree, view, W, H, { expandPx: 1e9 }).length; // nothing expands → roots only

    expect(fine).toBeGreaterThan(mid); // finer threshold resolves more glyphs…
    expect(mid).toBeGreaterThan(coarse); // …coarser collapses them (monotone)

    // At the coarsest threshold the frontier is exactly the root aggregates — a handful, not N.
    const rootCount = tree.size - tree.levelOffset[tree.levelCount - 1]!;
    expect(coarse).toBeLessThanOrEqual(rootCount);
    expect(coarse).toBeLessThan(N / 50); // work ∝ visible detail, independent of the node count
    expect(coarse).toBeGreaterThan(0);
  });

  it("viewport culling bounds the frontier: zooming into a region draws far fewer than N", () => {
    const N = 5000;
    const { g, tree } = seededClusteredTree(N);
    const out = wholeView(g, N);
    // Zoom 6× into the layout centre — most of the graph scrolls off-screen and is culled.
    const k = out.k * 6;
    const cx = (W / 2 - out.x) / out.k, cy = (H / 2 - out.y) / out.k; // world point at screen centre
    const view = { k, x: W / 2 - cx * k, y: H / 2 - cy * k };

    const frontier = cut(tree, view, W, H, { expandPx: 48 });
    expect(frontier.length).toBeGreaterThan(0); // the region isn't empty
    expect(frontier.length).toBeLessThan(N / 2); // …but the off-screen majority is culled
    expect(frontier.length).toBeLessThanOrEqual(tree.size); // never more than the whole tree
  });
});

describe("frontierCircles", () => {
  const treeOnLine = () => {
    const g = buildGraph({ nodeCount: 4, source: [0, 2, 1], target: [1, 3, 2], weight: [2, 2, 1] });
    g.positions.set([0, 0, 2, 0, 10, 0, 12, 0]);
    const tree = buildLODTree(g, { minNodes: 2 });
    computeLODGeometry(tree, g, new Float32Array([4, 4, 4, 4])); // aggregate radius = √32 ≈ 5.657
    return tree;
  };

  it("draws leaves and aggregates at their tree radius, with distinct fills", () => {
    const tree = treeOnLine();
    const c = frontierCircles(tree, new Uint32Array([0, 4]), { nodeFill: "#ff0000", aggregateFill: "#00ff00" });

    expect(c.count).toBe(2);
    expect(c.radii[0]).toBeCloseTo(4); // leaf 0
    expect(c.radii[1]).toBeCloseTo(Math.sqrt(32)); // aggregate 4
    expect(Array.from(c.colors)).toEqual([255, 0, 0, 255, 0, 255, 0, 255]); // leaf red, aggregate green
  });

  it("caps aggregate radius (not leaves) at maxAggregateRadius", () => {
    const tree = treeOnLine();
    const c = frontierCircles(tree, new Uint32Array([0, 4]), {
      nodeFill: "#000",
      aggregateFill: "#000",
      maxAggregateRadius: 5,
    });
    expect(c.radii[0]).toBeCloseTo(4); // leaf uncapped
    expect(c.radii[1]).toBeCloseTo(5); // aggregate clamped from √32 to 5
  });
});

describe("declutterFrontier", () => {
  // Four leaves on a line at x = 0,2,10,12 (radius 4); strength weights [2,3,3,2].
  const treeOnLine = () => {
    const g = buildGraph({ nodeCount: 4, source: [0, 2, 1], target: [1, 3, 2], weight: [2, 2, 1] });
    g.positions.set([0, 0, 2, 0, 10, 0, 12, 0]);
    const tree = buildLODTree(g, { minNodes: 2 });
    computeLODGeometry(tree, g, new Float32Array([4, 4, 4, 4]));
    return tree;
  };

  it("drops lower-importance glyphs covered by a kept one, keeping the higher-strength member", () => {
    const tree = treeOnLine();
    // screen-sized radius 4, default spacing 2 (centres must be >= 16px apart): every pair here is closer
    // (0,1: 2px; 1,2: 8px; 2,3: 2px), so only the strongest glyph survives. 1 and 2 tie on strength 3; 1 comes first.
    // 1 and 2 only touch (8px), so the default hides a glyph that doesn't overlap anything (#512, by design).
    const kept = declutterFrontier(tree, new Uint32Array([0, 1, 2, 3]), { k: 1, x: 0, y: 0 }, 200, 200, {
      screenSized: true,
      k: 1,
    });
    expect(Array.from(kept)).toEqual([1]);
  });

  it("spacing 1 drops only real overlaps", () => {
    const tree = treeOnLine();
    // spacing 1: centres must be >= 8px apart. 0 overlaps 1 (2px) and 3 overlaps 2 (2px), but 1 and 2
    // only touch (8px), so the two strongest stay.
    const kept = declutterFrontier(tree, new Uint32Array([0, 1, 2, 3]), { k: 1, x: 0, y: 0 }, 200, 200, {
      screenSized: true,
      k: 1,
      spacing: 1,
    });
    expect(Array.from(kept)).toEqual([1, 2]);
  });

  it("keeps every glyph when nothing overlaps", () => {
    const tree = treeOnLine();
    // Aggregates at x = 1 and x = 11, radius √32 ≈ 5.66 (sum ≈ 11.3). Their screen centres
    // are 30px apart at k = 3 (> 2 × 11.3 = 22.6, the default spacing 2) → both kept. (Screen-sized radius stays constant.)
    const kept = declutterFrontier(tree, new Uint32Array([4, 5]), { k: 3, x: 0, y: 0 }, 200, 200, {
      screenSized: true,
      k: 3,
    });
    expect(Array.from(kept).sort((a, b) => a - b)).toEqual([4, 5]);
  });

  it("keeps kept glyphs overlap-free (no overdraw) on a dense cluster", () => {
    // 16 leaves packed in a small box, radius 4 each; declutter must leave a non-overlapping subset.
    const N = 16;
    const source: number[] = [];
    const target: number[] = [];
    for (let i = 1; i < N; i++) {
      source.push(0);
      target.push(i); // star so they coarsen into one tree
    }
    const g = buildGraph({ nodeCount: N, source, target });
    for (let i = 0; i < N; i++) {
      g.positions[i * 2] = (i % 4) * 3; // 4×4 grid, 3px spacing ⇒ heavy overlap at radius 4
      g.positions[i * 2 + 1] = Math.floor(i / 4) * 3;
    }
    const tree = buildLODTree(g, { minNodes: 2 });
    computeLODGeometry(tree, g, new Float32Array(N).fill(4));
    const frontier = Uint32Array.from({ length: N }, (_, i) => i);

    const kept = declutterFrontier(tree, frontier, { k: 1, x: 0, y: 0 }, 200, 200, { screenSized: true, k: 1 });

    expect(kept.length).toBeLessThan(N); // some dropped
    for (let a = 0; a < kept.length; a++) {
      for (let b = a + 1; b < kept.length; b++) {
        const ga = kept[a]!;
        const gb = kept[b]!;
        const dx = tree.cx[ga]! - tree.cx[gb]!;
        const dy = tree.cy[ga]! - tree.cy[gb]!;
        const dist = Math.hypot(dx, dy);
        expect(dist).toBeGreaterThanOrEqual(tree.radius[ga]! + tree.radius[gb]! - 1e-6); // no overlap
      }
    }
  });

  // The greedy pass visits glyphs by importance, which is a random walk over the frontier: with the
  // projected columns in frontier order every candidate read missed the cache on a large frontier (#365).
  it("projects in visit order, so the greedy pass reads its candidates sequentially, and keeps the same set", () => {
    const N = 6000;
    let s = 11 >>> 0;
    const rng = (): number => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    const positions = Float32Array.from({ length: 2 * N }, () => rng() * 440 - 20); // some centres off-screen
    const radii = Float32Array.from({ length: N }, () => (rng() < 0.05 ? 5 + rng() * 21 : 2 + rng()));
    const weights = Float32Array.from({ length: N }, () => Math.floor(rng() * 500)); // ties: the frontier order decides
    const tree = buildMortonLODTree(positions, N);
    computeLODPositions(tree, positions);
    computeLODStyle(tree, radii, weights);
    // Leaves plus their aggregates, the parent + child pairs a cross-fade puts on screen together.
    const frontier = Uint32Array.from({ length: tree.size }, (_, i) => tree.size - 1 - i);
    const F = frontier.length;
    const t = { k: 1.25, x: 3, y: -2 };
    const at = (column: ArrayLike<number>, i: number): number => column[frontier[i] ?? -1] ?? NaN;
    const parent = tree.parent ?? new Int32Array(0);
    const isAncestor = (a: number, b: number): boolean => {
      for (let p = parent[b] ?? -1; p >= 0; p = parent[p] ?? -1) if (p === a) return true;
      return false;
    };

    const scratch = makeDeclutterFrontierScratch();
    const keptCounts: number[] = [];
    for (const fadeAlpha of [undefined, new Float32Array(F).fill(0.5)]) {
      for (const screenSized of [true, false]) {
        const name = `${fadeAlpha ? "cross-fade" : "no fade"}, ${screenSized ? "screen" : "world"} radii`;
        const got = declutterFrontier(tree, frontier, t, 500, 500, { screenSized, k: t.k, maxAggregateRadius: 26, spacing: 1, fadeAlpha }, scratch);

        // Reference: columns in frontier order, visited through a comparator-sorted importance order.
        const px = Float64Array.from(frontier, (_, i) => at(tree.cx, i) * t.k + t.x);
        const py = Float64Array.from(frontier, (_, i) => at(tree.cy, i) * t.k + t.y);
        const pr = Float64Array.from(frontier, (g, i) => (g < N ? at(tree.radius, i) : Math.min(at(tree.radius, i), 26)) * (screenSized ? 1 : t.k));
        const order = Uint32Array.from({ length: F }, (_, i) => i).sort((a, b) => at(tree.weight, b) - at(tree.weight, a) || a - b);
        const ignore = fadeAlpha
          ? (i: number, j: number): boolean => isAncestor(frontier[i] ?? -1, frontier[j] ?? -1) || isAncestor(frontier[j] ?? -1, frontier[i] ?? -1)
          : undefined;
        const flags = declutterScreen(F, px, py, pr, order, 500, 500, 1, new Uint8Array(F), declutterScratch(), ignore);
        expect(Array.from(got), `${name}: kept set`).toEqual(Array.from(frontier).filter((_, i) => flags[i] === 1));
        keptCounts.push(got.length);

        for (const [column, want] of [[scratch.px, px], [scratch.py, py], [scratch.pr, pr]] as const) {
          const outOfOrder = order.findIndex((i, v) => column[v] !== want[i]);
          expect(outOfOrder, `${name}: first projected column entry not in visit order`).toBe(-1);
        }
      }
    }
    // The fixture exercises both: declutter hides most glyphs, and the ancestor exemption keeps more.
    expect(keptCounts[0]).toBeLessThan(F / 2);
    expect(keptCounts[2]).toBeGreaterThan(keptCounts[0] ?? Infinity);
  });
});

describe("superEdges (line style) over a coarsening tree", () => {
  const lineStyle = { linkStyle: "line" as const, directed: false, widthOf: () => 1, colorOf: (): [number, number, number, number] => [0, 0, 0, 255], bend: 0, arrowSize: 3 };
  const ALL = { minX: -1e6, maxX: 1e6, minY: -1e6, maxY: 1e6 }; // everything on-screen
  const make = () => {
    // Directed edges 0→1, 2→3 (intra-aggregate) and 1→2 (cross) — buildLODTree now also derives the
    // flow-weighted super-edge CSR (so structural and module trees share the edge path).
    const g = buildGraph({ nodeCount: 4, source: [0, 2, 1], target: [1, 3, 2], weight: [2, 2, 1], directed: true });
    g.positions.set([0, 0, 2, 0, 10, 0, 12, 0]);
    const tree = buildLODTree(g, { minNodes: 2 });
    computeLODGeometry(tree, g, new Float32Array([4, 4, 4, 4]));
    return { tree };
  };

  it("links leaf neighbours present in the frontier (from the super-edge CSR)", () => {
    const { tree } = make();
    const { lines } = superEdges(tree, new Uint32Array([0, 1, 2, 3]), lineStyle, ALL);
    expect(lines!.count).toBe(3); // 0→1, 1→2, 2→3
  });

  it("links aggregate neighbours by accumulated flow when both are visible", () => {
    const { tree } = make();
    const { lines } = superEdges(tree, new Uint32Array([4, 5]), lineStyle, ALL);
    expect(lines!.count).toBe(1); // the 4→5 bridge
    expect(Array.from(lines!.sources.slice(0, 2))).toEqual([1, 0]); // centroid of aggregate 4
    expect(Array.from(lines!.targets.slice(0, 2))).toEqual([11, 0]); // centroid of aggregate 5
  });

  it("skips an off-frontier neighbour that is on-screen (collapsed↔expanded → deferred), no dangling", () => {
    const { tree } = make();
    // Only aggregate 4 visible; 5 is on-screen (ALL rect) but not on the frontier → skipped.
    const { lines } = superEdges(tree, new Uint32Array([4]), lineStyle, ALL);
    expect(lines ? lines.count : 0).toBe(0);
  });

  it("keeps the edge to an off-SCREEN neighbour (drawn toward it, exiting the view)", () => {
    const { tree } = make();
    // Aggregate 4 visible; 5's centroid (x≈11) is right of the viewport → off-screen → edge kept.
    const view = { minX: -5, maxX: 5, minY: -5, maxY: 5 };
    const { lines } = superEdges(tree, new Uint32Array([4]), lineStyle, view);
    expect(lines!.count).toBe(1);
    expect(Array.from(lines!.targets.slice(0, 2))).toEqual([11, 0]); // toward off-screen aggregate 5
  });
});

describe("buildSpatialLODTree (#103 edge-less point clouds)", () => {
  // Deterministic LCG → reproducible clouds without Math.random.
  function rng(seed: number) {
    let s = seed >>> 0;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  }
  function cloud(n: number, span = 1000, seed = 3) {
    const r = rng(seed);
    const pos = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      pos[i * 2] = r() * span;
      pos[i * 2 + 1] = r() * span;
    }
    return pos;
  }

  it("builds a multi-level quadtree whose leaves are the points (4 corners → 4 quadrants under a root)", () => {
    const pos = Float32Array.from([0, 0, 10, 0, 0, 10, 10, 10]); // one point per quadrant
    // One point per bottom cell (#343: the default bucket of 8 would hold all four in the root).
    const tree = buildSpatialLODTree(pos, 4, { bucket: 1 });

    expect(tree.leafCount).toBe(4);
    expect(tree.levelCount).toBe(3); // points (0), four 1-point cells (1), root (2)
    expect(tree.size).toBe(9); // 4 points + 4 leaf cells + 1 root
    expect(Array.from(tree.levelOffset)).toEqual([0, 4, 8, 9]);
    // the single root (coarsest level) has all four points as descendants
    const root = tree.size - 1;
    computeLODPositions(tree, pos);
    computeLODStyle(tree, new Float32Array(4).fill(2), new Float32Array(4));
    expect(tree.count[root]).toBe(4);
    expect(tree.cx[root]).toBeCloseTo(5);
    expect(tree.cy[root]).toBeCloseTo(5);
  });

  it("aggregates geometry: a cell's centroid/count come from its descendant points", () => {
    const pos = Float32Array.from([0, 0, 10, 0, 0, 10, 10, 10]);
    const tree = buildSpatialLODTree(pos, 4);
    computeLODPositions(tree, pos);
    computeLODStyle(tree, new Float32Array(4).fill(2), new Float32Array(4));
    // every point is a leaf at its own position, count 1, extent 0
    for (let i = 0; i < 4; i++) {
      expect(tree.count[i]).toBe(1);
      expect(tree.extent[i]).toBe(0);
      expect(tree.cx[i]).toBeCloseTo(pos[i * 2]!);
    }
    // the root aggregates all four (area-additive radius √(4·2²) = 4)
    const root = tree.size - 1;
    expect(tree.radius[root]).toBeCloseTo(Math.sqrt(4 * 4));
  });

  it("expandPx collapses the frontier toward the root aggregates, and viewport culling bounds it", () => {
    const N = 8000;
    const pos = cloud(N);
    const tree = buildSpatialLODTree(pos, N);
    computeLODPositions(tree, pos);
    computeLODStyle(tree, new Float32Array(N).fill(3), new Float32Array(N));

    const W = 1000, H = 1000;
    const kOut = (0.9 * W) / 1000; // whole cloud framed
    const viewOut = { k: kOut, x: W / 2 - 500 * kOut, y: H / 2 - 500 * kOut };

    // The detail knob: a coarser threshold draws strictly fewer glyphs (deterministic, density-free).
    const fine = cut(tree, viewOut, W, H, { expandPx: 4 }).length;
    const mid = cut(tree, viewOut, W, H, { expandPx: 64 }).length;
    const coarse = cut(tree, viewOut, W, H, { expandPx: 1e9 }).length; // nothing expands → root only
    expect(fine).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(coarse);
    const rootCount = tree.size - tree.levelOffset[tree.levelCount - 1]!;
    expect(coarse).toBeLessThanOrEqual(rootCount);
    expect(coarse).toBeLessThan(N / 50); // a handful of glyphs for thousands of points

    // Viewport culling: zoom 6× into the centre → most points scroll off-screen and are culled.
    const kIn = kOut * 6;
    const viewIn = { k: kIn, x: W / 2 - 500 * kIn, y: H / 2 - 500 * kIn };
    const inn = cut(tree, viewIn, W, H, { expandPx: 48 });
    expect(inn.length).toBeGreaterThan(0);
    expect(inn.length).toBeLessThan(N / 2);
  });

  it("handles coincident points (bucketed, not infinite recursion) and tiny inputs", () => {
    const coincident = new Float32Array(200); // 100 points all at (0,0)
    const tree = buildSpatialLODTree(coincident, 100);
    computeLODPositions(tree, coincident);
    computeLODStyle(tree, new Float32Array(100).fill(1), new Float32Array(100));
    const root = tree.size - 1;
    expect(tree.count[root]).toBe(100); // all 100 accounted for

    const single = buildSpatialLODTree(Float32Array.from([5, 5]), 1);
    expect(single.levelCount).toBe(1);
    expect(single.size).toBe(1);
    expect(buildSpatialLODTree(new Float32Array(0), 0).size).toBe(0);
  });
});

describe("pickFrontier (#105 N7a — CPU hit-test on the cut frontier)", () => {
  // Nodes spread far apart so leaf glyphs (radius 4) don't overlap at k=1; aggregates 4={0,1} at
  // cx=50 and 5={2,3} at cx=250, each radius √(4²+4²) ≈ 5.657 (area-additive).
  const spreadTree = () => {
    const g = pairedGraph();
    g.positions.set([0, 0, 100, 0, 200, 0, 300, 0]);
    const tree = buildLODTree(g, { minNodes: 2 });
    computeLODGeometry(tree, g, new Float32Array([4, 4, 4, 4]));
    return tree;
  };
  const noScale = { screenSized: false };
  const id = { k: 1, x: 0, y: 0 };

  it("resolves the leaf whose drawn circle contains the point, −1 on a miss", () => {
    const tree = spreadTree();
    const f = Uint32Array.from([0, 1, 2, 3]);
    expect(pickFrontier(tree, f, 0, 0, id, noScale)).toBe(0);
    expect(pickFrontier(tree, f, 100, 0, id, noScale)).toBe(1);
    expect(pickFrontier(tree, f, 300, 0, id, noScale)).toBe(3);
    expect(pickFrontier(tree, f, 2, 2, id, noScale)).toBe(0); // dist √8 ≈ 2.83 ≤ 4
    expect(pickFrontier(tree, f, 5, 0, id, noScale)).toBe(-1); // dist 5 > radius 4
    expect(pickFrontier(tree, f, 50, 0, id, noScale)).toBe(-1); // between two leaves
  });

  it("resolves aggregates at their area-additive radius", () => {
    const tree = spreadTree();
    const f = Uint32Array.from([4, 5]);
    expect(pickFrontier(tree, f, 50, 0, id, noScale)).toBe(4);
    expect(pickFrontier(tree, f, 250, 0, id, noScale)).toBe(5);
    expect(pickFrontier(tree, f, 50, 5, id, noScale)).toBe(4); // 5 < 5.657
    expect(pickFrontier(tree, f, 50, 6, id, noScale)).toBe(-1); // 6 > 5.657
  });

  it("applies the view transform (world radius scales by k, centre by k+translate)", () => {
    const tree = spreadTree();
    const f = Uint32Array.from([0]);
    const t = { k: 2, x: 10, y: 0 }; // node 0 → screen (10,0), on-screen radius 4·2 = 8
    expect(pickFrontier(tree, f, 10, 0, t, noScale)).toBe(0);
    expect(pickFrontier(tree, f, 17, 0, t, noScale)).toBe(0); // dist 7 < 8
    expect(pickFrontier(tree, f, 19, 0, t, noScale)).toBe(-1); // dist 9 > 8
  });

  it("treats radii as constant pixels when screenSized (no ×k)", () => {
    const tree = spreadTree();
    const f = Uint32Array.from([0]);
    const t = { k: 2, x: 0, y: 0 }; // screen radius stays 4px, not 8
    expect(pickFrontier(tree, f, 3, 0, t, { screenSized: true })).toBe(0);
    expect(pickFrontier(tree, f, 5, 0, t, { screenSized: true })).toBe(-1);
  });

  it("clamps aggregate hit radius to maxAggregateRadius, but never leaves", () => {
    const tree = spreadTree();
    expect(pickFrontier(tree, Uint32Array.from([4]), 50, 4, id, { screenSized: false, maxAggregateRadius: 3 })).toBe(-1); // 4 > clamp 3
    expect(pickFrontier(tree, Uint32Array.from([4]), 50, 2, id, { screenSized: false, maxAggregateRadius: 3 })).toBe(4);
    expect(pickFrontier(tree, Uint32Array.from([0]), 0, 4, id, { screenSized: false, maxAggregateRadius: 3 })).toBe(0); // leaf radius 4 uncapped
  });

  it("returns the topmost (last-drawn) glyph when circles overlap", () => {
    // Line tree: nodes 0,1 at x=0,2 (radius 4) overlap; the point (1,0) is inside both.
    const g = pairedGraph();
    g.positions.set([0, 0, 2, 0, 10, 0, 12, 0]);
    const tree = buildLODTree(g, { minNodes: 2 });
    computeLODGeometry(tree, g, new Float32Array([4, 4, 4, 4]));
    expect(pickFrontier(tree, Uint32Array.from([0, 1]), 1, 0, id, noScale)).toBe(1); // 1 drawn after 0
    expect(pickFrontier(tree, Uint32Array.from([1, 0]), 1, 0, id, noScale)).toBe(0); // 0 drawn after 1
  });

  it("misses on an empty frontier", () => {
    expect(pickFrontier(spreadTree(), new Uint32Array(0), 0, 0, id, noScale)).toBe(-1);
  });
});
