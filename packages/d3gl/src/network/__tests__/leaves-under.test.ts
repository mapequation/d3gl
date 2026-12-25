import { describe, it, expect } from "vitest";
import { leavesUnder, lodTreeFromTopology, ancestorAwareSelected, markHolders, HOLDS_SELECTED } from "../lod.js";
import type { LODTopology } from "../lod.js";

/**
 * Minimal 4-leaf balanced tree (no geometry, no super-edges):
 *   root 6
 *   ├─ 4 ─ {0, 1}
 *   └─ 5 ─ {2, 3}
 * Leaves are global ids [0, leafCount) and equal the original node ids.
 */
function tinyTree(): LODTopology {
  return {
    size: 7,
    leafCount: 4,
    levelCount: 3,
    levelOffset: new Uint32Array([0, 4, 6, 7]),
    // children CSR: only nodes 4,5,6 have children.
    childOffset: new Uint32Array([0, 0, 0, 0, 0, 2, 4, 6]),
    children: new Uint32Array([0, 1, 2, 3, 4, 5]),
    edgeOffset: new Uint32Array(8),
    edgeNeighbors: new Uint32Array(0),
  };
}

describe("leavesUnder", () => {
  it("returns the single leaf for a leaf node", () => {
    expect(leavesUnder(tinyTree(), 2)).toEqual([2]);
  });

  it("returns a subtree's leaves, sorted, for an aggregate", () => {
    const t = tinyTree();
    expect(leavesUnder(t, 4)).toEqual([0, 1]);
    expect(leavesUnder(t, 5)).toEqual([2, 3]);
    expect(leavesUnder(t, 6)).toEqual([0, 1, 2, 3]); // whole tree
  });

  it("is deterministic regardless of children traversal order", () => {
    // A reversed child order must still yield the same sorted leaf set.
    const t = tinyTree();
    t.children = new Uint32Array([1, 0, 3, 2, 5, 4]);
    expect(leavesUnder(t, 6)).toEqual([0, 1, 2, 3]);
  });
});

describe("lodTreeFromTopology — count (#105)", () => {
  it("fills leaf-descendant count from topology (the worker path streams cx/cy/extent, not count)", () => {
    // Reproduces the 'aggregate shows 0 nodes' bug: a worker-streamed tree never re-runs the per-frame
    // computeLODPositions on the main thread, so count must be filled at construction.
    const tree = lodTreeFromTopology(tinyTree());
    expect(Array.from(tree.count)).toEqual([1, 1, 1, 1, 2, 2, 4]); // leaves=1, modules=2, root=4
  });
});

describe("ancestorAwareSelected (#162)", () => {
  // tinyTree: root 6 ├─ 4 ─ {0,1}  └─ 5 ─ {2,3}; parent pointers for that tree.
  const parent = Int32Array.from([4, 4, 5, 5, 6, 6, -1]);

  it("selecting an aggregate marks its whole subtree, not ancestors/siblings", () => {
    const sel = new Set([4]); // the aggregate over leaves 0, 1
    const isSel = ancestorAwareSelected(parent, (g) => sel.has(g), new Uint8Array(7));
    expect([0, 1, 4].map((g) => isSel(g))).toEqual([true, true, true]); // node 4 + its descendants
    expect([2, 3, 5, 6].map((g) => isSel(g))).toEqual([false, false, false, false]); // sibling module, root
  });

  it("selecting a leaf marks only that leaf (no ancestor inflation)", () => {
    const isSel = ancestorAwareSelected(parent, (g) => g === 2, new Uint8Array(7));
    expect(isSel(2)).toBe(true);
    expect([0, 1, 3, 4, 5, 6].map((g) => isSel(g))).toEqual([false, false, false, false, false, false]);
  });

  it("selecting the root marks every node", () => {
    const isSel = ancestorAwareSelected(parent, (g) => g === 6, new Uint8Array(7));
    expect([0, 1, 2, 3, 4, 5, 6].map((g) => isSel(g))).toEqual([true, true, true, true, true, true, true]);
  });

  it("walks a node once per selection: every later read, by any caller of the same flags, asks the set nothing (#540)", () => {
    let asked = 0;
    const flags = new Uint8Array(7);
    const predicate = () => ancestorAwareSelected(parent, (g) => { asked++; return g === 4; }, flags);
    const answers = [0, 1, 2, 3, 4, 5, 6].map(predicate());
    expect(asked).toBeLessThanOrEqual(2 * 7); // each node, and the answered ancestor its walk stops at
    asked = 0;
    expect([0, 1, 2, 3, 4, 5, 6].map(predicate())).toEqual(answers);
    expect(asked).toBe(0);
  });

  it("shares the flags with the holders over changing selections, as a walk of every chain says (#540)", () => {
    // A random tree, parents after children; each selection starts the flags over.
    const n = 400;
    let seed = 3;
    const rng = (): number => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const up = Int32Array.from({ length: n }, (_, g) => (g === n - 1 ? -1 : g + 1 + Math.floor(rng() * Math.min(20, n - 1 - g))));
    const flags = new Uint8Array(n);
    for (let round = 0; round < 20; round++) {
      const sel = new Set(Array.from({ length: round }, () => Math.floor(rng() * n)));
      const under = Array.from({ length: n }, () => false);
      const holds = Array.from({ length: n }, () => false);
      for (let g = 0; g < n; g++) {
        for (let a = g; a >= 0; a = up[a] ?? -1) {
          if (sel.has(a)) under[g] = true;
          if (sel.has(g) && a !== g) holds[a] = true;
        }
      }
      markHolders(up, sel, flags);
      const isSel = ancestorAwareSelected(up, (g) => sel.has(g), flags);
      expect(under.map((_, g) => isSel(g))).toEqual(under);
      expect(Array.from(flags, (f) => (f & HOLDS_SELECTED) !== 0)).toEqual(holds); // the answers left the holders alone
    }
  });
});

describe("markHolders (#538)", () => {
  // tinyTree: root 6 ├─ 4 ─ {0,1}  └─ 5 ─ {2,3}; parent pointers for that tree.
  const parent = Int32Array.from([4, 4, 5, 5, 6, 6, -1]);
  const holders = (flags: Uint8Array): number[] => [...flags.keys()].filter((g) => flags[g] === 1);

  it("marks every strict ancestor of a selected leaf, and nothing else", () => {
    const flags = new Uint8Array(7);
    expect(markHolders(parent, new Set([2]), flags)).toBe(2);
    expect(holders(flags)).toEqual([5, 6]);
  });

  it("marks each holder once, however many selected nodes it holds", () => {
    const flags = new Uint8Array(7);
    expect(markHolders(parent, [0, 1, 2, 3, 4, 5], flags)).toBe(3); // a climb stops at the first holder already marked
    expect(holders(flags)).toEqual([4, 5, 6]);
  });

  it("a selected module holds too when a selected node is under it", () => {
    const flags = new Uint8Array(7);
    markHolders(parent, [4, 0], flags);
    expect(holders(flags)).toEqual([4, 6]);
  });

  it("clears the previous marks before marking again", () => {
    const flags = new Uint8Array(7);
    markHolders(parent, [2], flags);
    markHolders(parent, [0], flags);
    expect(holders(flags)).toEqual([4, 6]);
    expect(markHolders(parent, [], flags)).toBe(0);
    expect(holders(flags)).toEqual([]);
  });

  it("skips ids that are not tree nodes, and the root holds nothing above it", () => {
    const flags = new Uint8Array(7);
    markHolders(parent, ["a", -1, 7, 99, 1.5, 6], flags);
    expect(holders(flags)).toEqual([]);
  });
});
