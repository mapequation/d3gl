/**
 * The CPU prep of the batched GPU nested layout (#355): slots, segments, per-slot data and links — the
 * same problem the CPU `nestedLayout` solves, laid out for one segmented solve.
 */
import { describe, expect, it } from "vitest";
import { buildCSR } from "../../graph.js";
import {
  EXACT_MAX, NESTED, Scratch, WARM_ALPHA, nestedLayout, setupModule, subtreeWeights, type NestedLayoutTopology,
} from "../../nested-layout.js";
import {
  NESTED_SPRING_GAIN_MAX,
  nestedSolverBuffers,
  nestedSolverResult,
  nestedSolverTopology,
  nestedSpringScale,
  type NestedSolverTopology,
} from "../nested-topology.js";
import { SPRING_CHUNK, buildHubChunks } from "../hub-chunks.js";
import { springRows } from "../spring-rows.js";
import { nestedLinks, type NestedLinks } from "./nested-links.js";
import { COLLISION_EXACT, collisionPlan } from "../collision-plan.js";
import { assertSegmentLocalEdges, slotSegments } from "../segments.js";
import { directedPartition, moduleStar, threeLevel, topo } from "../../__tests__/nested-fixtures.js";
import { NestedJacobiReference } from "./nested-jacobi-reference.js";
import { buildModuleLODTree, type ModuleNode } from "../../modules.js";

describe("nestedSolverTopology — one segmented solve over a module tree (#355)", () => {
  const tree = topo(threeLevel(3, 40, 5)); // 3 top modules × 40 sub-modules (> EXACT_MAX children) × 5 leaves
  const solver = nestedSolverTopology(tree, { iterations: 50 });
  const S = solver.segStart.length;

  it("has a slot for every non-root tree node, each in its parent's segment, in children-CSR order", () => {
    expect(solver.slotCount).toBe(tree.size - 1);
    expect(solver.nodeSlot[solver.root]).toBe(-1);
    for (let slot = 0; slot < solver.slotCount; slot++) expect(solver.nodeSlot[solver.slotNode[slot] ?? 0]).toBe(slot);
    for (let s = 0; s < S; s++) {
      const g = solver.segModule[s] ?? 0;
      const first = tree.childOffset[g] ?? 0;
      expect(solver.segCount[s]).toBe((tree.childOffset[g + 1] ?? 0) - first);
      for (let i = 0; i < (solver.segCount[s] ?? 0); i++) {
        expect(solver.slotNode[(solver.segStart[s] ?? 0) + i]).toBe(tree.children[first + i]);
      }
      // The composition walks each segment's owner — its parent module's own slot.
      expect(solver.segOwner[s]).toBe(solver.nodeSlot[g]);
    }
  });

  it("sorts segments by (parent depth, parent id), so each depth's slots are contiguous", () => {
    const depthOf = (g: number): number => {
      let d = 0;
      for (let p = tree.parent[g] ?? -1; p >= 0; p = tree.parent[p] ?? -1) d++;
      return d;
    };
    for (let s = 1; s < S; s++) {
      const a = solver.segModule[s - 1] ?? 0;
      const b = solver.segModule[s] ?? 0;
      expect(depthOf(a) < depthOf(b) || (depthOf(a) === depthOf(b) && a < b)).toBe(true);
      expect(solver.segStart[s]).toBe((solver.segStart[s - 1] ?? 0) + (solver.segCount[s - 1] ?? 0));
    }
    expect(solver.depth).toBe(3);
  });

  it("gives each slot the CPU module setup's radius and seed", () => {
    const { weight } = subtreeWeights(tree, undefined);
    const scratch = new Scratch();
    for (let s = 0; s < S; s++) {
      const g = solver.segModule[s] ?? 0;
      const k = solver.segCount[s] ?? 0;
      if (k < 2) continue;
      setupModule(tree, g, tree.childOffset[g] ?? 0, tree.childOffset[g + 1] ?? 0, weight, 0.45, scratch, null);
      const base = solver.segStart[s] ?? 0;
      for (let i = 0; i < k; i++) {
        expect(solver.radius[base + i]).toBe(Math.fround(scratch.rad[i] ?? 0));
        expect(solver.seed[2 * (base + i)]).toBe(Math.fround(scratch.x[i] ?? 0));
        expect(solver.seed[2 * (base + i) + 1]).toBe(Math.fround(scratch.y[i] ?? 0));
      }
    }
  });

  it("carries the springs' CSR built — rows, relaxed weights and hub chunks — so the main thread only uploads it (#381)", () => {
    const { tree: directed, flow } = directedPartition();
    const star = moduleStar(SPRING_CHUNK + 20);
    const cases: { name: string; tree: NestedLayoutTopology; size?: Float32Array; hubs: boolean; relaxed: boolean }[] = [
      { name: "three levels", tree, hubs: false, relaxed: false },
      { name: "a directed partition's hubs past the spring bound", tree: topo(directed), size: flow, hubs: false, relaxed: true },
      { name: "a hub row longer than SPRING_CHUNK", tree: star, hubs: true, relaxed: true },
    ];
    for (const c of cases) {
      const built = nestedSolverTopology(c.tree, { size: c.size });
      const links = nestedLinks(c.tree, built, c.size);
      expect(links.edgeCount, c.name).toBeGreaterThan(0);
      // What the main thread used to build from the links: buildCSR, each row times its slot's relaxation.
      const csr = buildCSR(built.slotCount, links.source, links.target, links.springWeight);
      const alpha0 = slotAlpha0(built);
      let relaxed = 0;
      const weights = (csr.weights ?? new Float32Array(0)).slice();
      for (let i = 0; i < built.slotCount; i++) {
        const omega = Math.fround(nestedSpringScale(alpha0[i] ?? 1, links.share[i] ?? 0));
        if (omega < 1) relaxed++;
        for (let p = csr.offsets[i] ?? 0; p < (csr.offsets[i + 1] ?? 0); p++) weights[p] = (weights[p] ?? 0) * omega;
      }
      expect(relaxed > 0, c.name).toBe(c.relaxed);
      const hubs = buildHubChunks(csr.offsets);
      expect(hubs.count > 0, c.name).toBe(c.hubs);
      expect(built.springs, c.name).toEqual({ offsets: csr.offsets, neighbors: csr.neighbors, weights, hubs });
      // Sibling links never cross segments: the solver's isolation holds by construction.
      const segs = Array.from(built.segStart, (start, s) => ({ start, count: built.segCount[s] ?? 0 }));
      expect(() =>
        assertSegmentLocalEdges(slotSegments(segs, built.slotCount), links.source, links.target, links.edgeCount),
      ).not.toThrow();
    }
  });

  it("marks lone children (k = 1) with no radius, seed or links: the composition places them itself", () => {
    // Module 1 has a single sub-module (1:1) holding 6 leaves; module 2 has two sub-modules.
    const records: ModuleNode[] = [];
    for (let id = 0; id < 12; id++) records.push({ id, path: id < 6 ? [1, 1, id + 1] : [2, (id % 2) + 1, id] });
    const t = topo(buildModuleLODTree(12, records, { source: [0, 6], target: [1, 7], weight: [1, 1] }));
    const single = nestedSolverTopology(t, {});
    let lone = 0;
    for (let s = 0; s < single.segStart.length; s++) {
      if ((single.segCount[s] ?? 0) !== 1) continue;
      lone++;
      const slot = single.segStart[s] ?? 0;
      expect(single.radius[slot]).toBe(0);
      expect(single.seed[2 * slot]).toBe(0);
      expect(single.seed[2 * slot + 1]).toBe(0);
      expect(single.springs.offsets[slot + 1]).toBe(single.springs.offsets[slot]);
      expect(Array.from(single.springs.neighbors).includes(slot)).toBe(false);
    }
    expect(lone).toBe(1);
    expect(single.segAlpha0.every((a) => a === 1)).toBe(true);
  });

  it("carries the collision plan of its own float32 radii and segments (#380)", () => {
    const flow = new Float32Array(tree.leafCount);
    for (let i = 0; i < flow.length; i++) flow[i] = 1 + ((i * 7919) % 97) ** 2; // uneven sub-module weights
    const sized = nestedSolverTopology(tree, { size: flow });
    const plan = collisionPlan(sized.radius, sized.segStart, sized.segCount, EXACT_MAX, NESTED.PAD);
    expect(sized.collision.slotCollide).toEqual(plan.slotCollide);
    expect(sized.collision.items).toEqual(plan.items);
    expect(sized.collision.segClasses).toEqual(plan.segClasses);
    expect(sized.collision.segCellSide).toEqual(plan.segCellSide);
    expect(sized.collision.binnedSlots).toEqual(plan.binnedSlots);
    expect(sized.collision.gatherWork).toBe(plan.gatherWork);
    // The 40-child segments' searches all cost more than their exact loops: no grid, every slot exact.
    for (let s = 0; s < sized.segStart.length; s++) {
      expect(sized.collision.segClasses[s]).toBe(0);
      const base = sized.segStart[s] ?? 0;
      for (let i = base; i < base + (sized.segCount[s] ?? 0); i++) expect((sized.collision.slotCollide[i] ?? 0) & COLLISION_EXACT).toBe(COLLISION_EXACT);
    }
  });

  it("starts warm-seeded segments at WARM_ALPHA and records where the result goes", () => {
    const cold = nestedLayout(tree);
    const warm = nestedSolverTopology(tree, { initial: cold.positions });
    expect(solver.place).toBeNull();
    expect(warm.place).not.toBeNull();
    expect(Array.from(warm.segAlpha0).some((a) => a === Math.fround(WARM_ALPHA))).toBe(true);
    // All-coincident positions (a graph never laid out) are the cold layout.
    const never = nestedSolverTopology(tree, { initial: new Float32Array(2 * tree.leafCount) });
    expect(never.place).toBeNull();
    expect(never.segAlpha0.every((a) => a === 1)).toBe(true);
  });

  it("nestedSolverResult places a warm result over the current map like the CPU (centroid and spread)", () => {
    const cold = nestedLayout(tree);
    const initial = cold.positions.map((v, i) => v * 0.5 + (i % 2 ? -300 : 200));
    const warm = nestedSolverTopology(tree, { initial });
    // Any positions and discs: the placement is a similarity transform onto the initial map's spread.
    const positions = cold.positions.slice();
    const discs = new Float32Array(4 * (tree.size - tree.leafCount));
    const out = nestedSolverResult(warm, positions, discs, initial, true);
    let mx = 0;
    let my = 0;
    let ix = 0;
    let iy = 0;
    for (let i = 0; i < tree.leafCount; i++) {
      mx += out.positions[2 * i] ?? 0;
      my += out.positions[2 * i + 1] ?? 0;
      ix += initial[2 * i] ?? 0;
      iy += initial[2 * i + 1] ?? 0;
    }
    expect(mx / tree.leafCount).toBeCloseTo(ix / tree.leafCount, 2);
    expect(my / tree.leafCount).toBeCloseTo(iy / tree.leafCount, 2);
    // A cold result passes through untouched.
    const same = cold.positions.slice();
    nestedSolverResult(solver, same, discs, undefined, true);
    expect(Array.from(same)).toEqual(Array.from(cold.positions));
  });

  it("a warm start placed by its seed (#454): the CPU's root disc and seed frame, and nothing placed after", () => {
    const cold = nestedLayout(tree);
    const initial = cold.positions.map((v, i) => v * 3 + (i % 2 ? -300 : 200));
    const seeded = nestedSolverTopology(tree, { initial, placeBy: "seed" });
    let seedFrame: Float32Array | null = null;
    const cpu = nestedLayout(tree, { initial, placeBy: "seed", onDepth: (d, p) => void (d === 0 && (seedFrame = p.slice())) });
    const root = seeded.root;
    expect(seeded.place).toBeNull();
    expect(seeded.rootX).toBeCloseTo(cpu.cx[root] ?? Number.NaN, 2);
    expect(seeded.rootY).toBeCloseTo(cpu.cy[root] ?? Number.NaN, 2);
    expect(seeded.rootRadius / (cpu.r[root] ?? Number.NaN)).toBeCloseTo(1, 5);
    expect(seeded.seedFrame).not.toBeNull();
    const frame = seeded.seedFrame ?? new Float32Array(0);
    const cpuFrame = seedFrame ?? new Float32Array(0);
    expect(frame).toHaveLength(2 * tree.leafCount);
    let worst = 0;
    for (let i = 0; i < frame.length; i++) worst = Math.max(worst, Math.abs((frame[i] ?? 0) - (cpuFrame[i] ?? 0)));
    expect(worst).toBeLessThan(1e-3 * seeded.rootRadius);
    // Its result passes through untouched: the root disc already placed it.
    const positions = cold.positions.slice();
    nestedSolverResult(seeded, positions, new Float32Array(4 * (tree.size - tree.leafCount)), initial, true);
    expect(Array.from(positions)).toEqual(Array.from(cold.positions));
    // Placed by its result (the default), and cold: the origin, and no seed frame.
    const placed = nestedSolverTopology(tree, { initial });
    expect([placed.rootX, placed.rootY, placed.seedFrame]).toEqual([0, 0, null]);
    expect([solver.rootX, solver.rootY, solver.seedFrame]).toEqual([0, 0, null]);
    // The seed frame's buffer is transferred with the rest.
    expect(new Set(nestedSolverBuffers(seeded))).toEqual(new Set(typedBuffers(seeded)));
  });

  it("hands a worker every typed array's buffer to transfer, once: nothing is cloned", () => {
    const buffers = nestedSolverBuffers(solver);
    expect(new Set(buffers).size).toBe(buffers.length);
    expect(new Set(buffers)).toEqual(new Set(typedBuffers(solver)));
  });
});

/** The buffer of every typed array reachable from `value`. */
function typedBuffers(value: object): ArrayBufferLike[] {
  if (ArrayBuffer.isView(value)) return [value.buffer];
  return Object.values(value).flatMap((v) => (typeof v === "object" && v !== null ? typedBuffers(v) : []));
}

/** The relaxation slot i's spring row carries: its weights over the unrelaxed ones (1 for a slot without links). */
function rowRelaxation(t: NestedSolverTopology, links: NestedLinks): Float64Array {
  const plain = springRows(links);
  return Float64Array.from({ length: t.slotCount }, (_, i) => {
    const p = plain.offsets[i] ?? 0;
    return p === plain.offsets[i + 1] ? 1 : (t.springs.weights?.[p] ?? Number.NaN) / (plain.weights?.[p] ?? Number.NaN);
  });
}

/** Each slot's segment's starting alpha. */
function slotAlpha0(t: NestedSolverTopology): Float64Array {
  const alpha0 = new Float64Array(t.slotCount);
  t.segStart.forEach((start, s) => alpha0.fill(t.segAlpha0[s] ?? 1, start, start + (t.segCount[s] ?? 0)));
  return alpha0;
}

/** Largest |local coordinate| of the float64 reference after each tick of a whole solve of `t`. */
function peaks(t: NestedSolverTopology): number[] {
  const ref = new NestedJacobiReference(t);
  const out: number[] = [];
  for (let tick = 0; tick < t.iterations; tick++) {
    ref.step();
    let peak = 0;
    for (let i = 0; i < t.slotCount; i++) peak = Math.max(peak, Math.abs(ref.x[i] ?? Number.NaN), Math.abs(ref.y[i] ?? Number.NaN));
    out.push(peak);
  }
  return out;
}

describe("the nested solve's spring relaxation: Jacobi springs stay stable at a hub (#355)", () => {
  const { tree, flow } = directedPartition();
  const solver = nestedSolverTopology(topo(tree), { size: flow });
  const links = nestedLinks(topo(tree), solver, flow);

  it("holds every slot's α₀ · ω · D to NESTED_SPRING_GAIN_MAX and leaves every other slot's springs as they are", () => {
    const { share } = links;
    const alpha0 = slotAlpha0(solver);
    const relaxation = rowRelaxation(solver, links);
    let relaxed = 0;
    for (let i = 0; i < solver.slotCount; i++) {
      const gain = (alpha0[i] ?? 1) * (share[i] ?? 0);
      const omega = relaxation[i] ?? 0;
      if (gain <= NESTED_SPRING_GAIN_MAX) expect(omega, `slot ${i}`).toBe(1);
      else {
        relaxed++;
        expect(omega * gain, `slot ${i}`).toBeCloseTo(NESTED_SPRING_GAIN_MAX, 6);
      }
    }
    // The directory page (D ≈ 38: 150 links at its pages' size) and module 2's two linked directories (D ≈ 3.7).
    expect(relaxed).toBe(3);
    expect(Math.max(...share)).toBeGreaterThan(30);
  });

  it("relaxes a warm segment's springs from its starting alpha: a hub a cold solve relaxes may keep its springs", () => {
    const cold = nestedLayout(topo(tree), { size: flow });
    const warm = nestedSolverTopology(topo(tree), { size: flow, initial: cold.positions });
    const warmLinks = nestedLinks(topo(tree), warm, flow);
    const { share } = warmLinks;
    const alpha0 = slotAlpha0(warm);
    const relaxation = rowRelaxation(warm, warmLinks);
    let kept = 0;
    for (let i = 0; i < warm.slotCount; i++) {
      const gain = (alpha0[i] ?? 1) * (share[i] ?? 0);
      if (gain <= NESTED_SPRING_GAIN_MAX) {
        expect(relaxation[i], `slot ${i}`).toBe(1);
        if ((share[i] ?? 0) > NESTED_SPRING_GAIN_MAX) kept++;
      } else expect((relaxation[i] ?? 0) * gain, `slot ${i}`).toBeCloseTo(NESTED_SPRING_GAIN_MAX, 6);
    }
    expect(Array.from(warm.segAlpha0).every((a) => a === Math.fround(WARM_ALPHA))).toBe(true);
    expect(kept, "hubs a cold solve relaxes but WARM_ALPHA keeps within the bound").toBe(2);
  });

  it("the bound: the stiffest capped mode damps at least as fast as a free slot's velocity, gravity included; past 16/9 it diverges", () => {
    // One mode of spring gain g, with gravity q = G · α, as a tick applies them: the predictor reads
    // gravity at x (v* = v − q · x), the springs read y = x + v*, then v' = keep · (v* − g · y), x' = x + v'.
    const keep = 1 - NESTED.DECAY;
    const tick = (g: number, q: number, x: number, v: number): [number, number] => {
      const vs = v - q * x;
      const next = keep * (vs - g * (x + vs));
      return [x + next, next];
    };
    /** The eigenvalues of one tick's map of (x, v), from its columns. */
    const roots = (g: number, q: number): number[] => {
      const [a, c] = tick(g, q, 1, 0);
      const [b, d] = tick(g, q, 0, 1);
      const trace = a + d;
      const det = a * d - b * c;
      const disc = trace * trace - 4 * det;
      return disc < 0 ? [Math.sqrt(det), Math.sqrt(det)] : [(trace + Math.sqrt(disc)) / 2, (trace - Math.sqrt(disc)) / 2];
    };
    const cap = 2 * NESTED_SPRING_GAIN_MAX; // two linked capped slots moving against each other: g = 2 · α · ω · D
    // Every gain from where a spring mode turns oscillating (g > 1) to the cap, and every gravity alpha
    // can give: the negative root stays within keep.
    for (let g = 1; g <= cap + 1e-12; g += (cap - 1) / 16) {
      for (const alpha of [0, 0.001, 0.1, 0.5, 1]) {
        expect(Math.min(...roots(g, NESTED.GRAVITY * alpha)), `g ${g.toFixed(3)}, α ${alpha}`).toBeGreaterThanOrEqual(-keep - 1e-12);
      }
    }
    // At the cap with alpha 1: 0.46 and −0.59 (NESTED_SPRING_GAIN_MAX's doc).
    const [up, down] = roots(cap, NESTED.GRAVITY);
    expect(up).toBeCloseTo(0.464, 3);
    expect(down).toBeCloseTo(-0.588, 3);
    // Gravity read at y like the springs would add to g: at the cap its negative root would pass keep.
    expect(Math.min(...roots(cap + NESTED.GRAVITY, 0))).toBeLessThan(-keep);
    // A free-running mode at the cap damps at least as fast as keep^t, with and without gravity.
    const run = (g: number, q: number, ticks: number): number => {
      let x = 1;
      let v = 0;
      for (let t = 0; t < ticks; t++) [x, v] = tick(g, q, x, v);
      return Math.hypot(x, v);
    };
    expect(run(cap, 0, 100)).toBeLessThan(2 * keep ** 100);
    expect(run(cap, NESTED.GRAVITY, 100)).toBeLessThan(2 * keep ** 100);
    expect(run((2 * (1 + keep)) / (3 * keep) + 0.01, 0, 400)).toBeGreaterThan(1);
  });

  it("keeps a directed partition's solve bounded every tick, where the unrelaxed Jacobi springs overflow float32", () => {
    // Local coordinates are the unit disc: siblings spread to about its size (NESTED.REPULSION_K), so a
    // stable solve stays within a few radii. The unrelaxed springs of the same tree peak past float32's
    // range (1.9e40 in float64 here): the GPU solve went non-finite on web-NotreDame's directed tree.
    const relaxed = peaks(solver);
    expect(relaxed.every(Number.isFinite)).toBe(true);
    expect(Math.max(...relaxed)).toBeLessThan(2);
    const unrelaxed = peaks({ ...solver, springs: springRows(links) });
    expect(Math.max(...unrelaxed)).toBeGreaterThan(3.4e38);
  });
});
