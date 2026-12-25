// ─────────────────────────────────────────────────────────────────────────────
// CPU prep of the batched GPU nested layout (#355, spec §11.1) — pure, node-tested.
// ─────────────────────────────────────────────────────────────────────────────
//
// The CPU nested layout (`nested-layout.ts`) solves each module's children in its own unit disc, top-down.
// A module's solve reads only static data (its children's weights, their sibling links, the spiral or
// warm seed); the parent's disc is read only when the result is mapped into it. So every module at every
// depth can solve at once: ONE segmented solve over all tree nodes except the root, segment = parent
// module, followed by a composition that maps each local solution into its parent's world disc.
//
// This module turns a module tree into that solve's data:
//
// - **Slots.** Every non-root tree node is a child in exactly one segment. Segments are sorted by
//   (parent depth, parent id), and within a segment the slots follow the children CSR — so a slot's local
//   index `slot − segment start` is the CPU solve's local child index.
// - **Per slot:** its unit-disc radius and seed position, from the CPU's own {@link setupModule} — the
//   GPU solves exactly the problem the CPU solves.
// - **Per segment:** its parent module, the parent's slot (the composition's owner) and its starting alpha
//   (1 cold, {@link WARM_ALPHA} warm).
// - **Collision:** the radius-class grid's static data — every slot's class, each segment's list, exact
//   slots and hash buckets (`collision-plan.ts`, #380).
// - **Springs:** every segment's sparsified, weighted sibling links in slot ids (a spring each way stays two
//   links, as the CPU solves it), as the rows the GPU gathers (`spring-rows.ts`, #381). They never cross
//   segments, by construction. Each slot's row carries its spring relaxation ω ≤ 1
//   ({@link nestedSpringScale}): the GPU applies all of a slot's springs at once (Jacobi), and ω keeps that
//   update stable at a hub, where the CPU's one link at a time needs none.
//
// k = 1 segments are FROZEN on the GPU: no forces act on a lone child (its seed is the origin), and the
// composition places it at its parent's centre with 0.9 of its radius, as the CPU does.
//
// Everything here is typed arrays, so the result can be posted from a worker with its buffers
// transferred. Cost: O(tree size + Σ links · log links) (the per-module link sparsification sorts).
import { collisionPlan, type CollisionPlan } from "./collision-plan.js";
import { springRows, type SpringRows } from "./spring-rows.js";
import {
  EXACT_MAX,
  NESTED,
  Scratch,
  SeededFrames,
  WARM_ALPHA,
  placeOver,
  recordSeedDiscs,
  seedDiscs,
  setupModule,
  subtreeWeights,
  warmStart,
  type NestedLayoutParams,
  type NestedLayoutResult,
  type NestedLayoutTopology,
} from "../nested-layout.js";

/**
 * The largest spring gain `α₀ · ω · D` a slot keeps on the GPU (see {@link nestedSpringScale}):
 * `(1 + keep) / (1 + 2 · keep)` with `keep = 1 − DECAY`, so 8/11.
 *
 * The CPU solve applies a module's links one after another, each from the positions the links before it
 * left, so each is a partial projection and the pass never overshoots. The GPU applies every link of a
 * slot at once from one predictor `y = x + v*` (Jacobi): slot i's velocity takes `½ · α · Σ_j w_ij · s_ij
 * · (y_j − y_i)`, where `s_ij = r_j² / (r_i² + r_j²)` is its share of the correction (the smaller disc
 * moves more). With `m = r²` and the relaxations `Ω = diag(ω)`, that operator is `−Ω M⁻¹ L`, L the
 * Laplacian of the symmetric weights `½ · w_ij · m_i · m_j / (m_i + m_j)`. A positive diagonal times a
 * symmetric positive semidefinite matrix has real, non-negative modes, and by Gershgorin their gains g lie
 * in `[0, 2 · α · max_i ω_i · D_i]`, where `D_i = ½ · Σ_j w_ij · s_ij` is slot i's summed share of its
 * links. The stiffest mode is two linked slots moving against each other, at `g = 2 · α · ω · D`.
 *
 * Per tick, a mode of gain g maps its `(x, v)` by a matrix of trace `1 + keep − 2 · keep · g` and
 * determinant `keep · (1 − g)`. It diverges past `g = 2 (1 + keep) / (3 · keep)` (16/9; on web-NotreDame's
 * directed Infomap tree 3,768 slots have a D past it, up to 135 at 612 links: a low-flow hub's disc is no
 * larger than its neighbours', so it takes half or more of each link's correction and D grows with its
 * degree). Up to `g = 2 (1 + keep) / (1 + 2 · keep)` (16/11) its oscillating (negative) root stays within
 * `keep`: the stiffest mode then damps at least as fast as a free slot's velocity. Every slot's
 * `α₀ · ω · D` is held to half that.
 *
 * Gravity keeps these modes: it is `G · α` for every slot of a segment (the identity on its modes), and
 * the predictor reads it at x, before the springs read `y`. With gravity `q = G · α`, the trace becomes
 * `1 + keep − keep · (2g + q − g · q)` and the determinant stays `keep · (1 − g)`, which moves a negative
 * root (g > 1) toward zero: at the cap with `q = G` (α = 1) the roots are 0.46 and −0.59. So the bound
 * holds with gravity. Were gravity read at `y` like the springs, it would add to g instead.
 */
export const NESTED_SPRING_GAIN_MAX = (2 - NESTED.DECAY) / (3 - 2 * NESTED.DECAY);

/**
 * Slot i's spring relaxation on the GPU, `ω_i = min(1, NESTED_SPRING_GAIN_MAX / (α₀ · D_i))`, from its
 * segment's starting alpha `alpha0` (alpha only decays from it) and its summed link share `share` = D_i
 * (see {@link NESTED_SPRING_GAIN_MAX}). ω scales only slot i's own spring terms: a slot within the bound
 * keeps the CPU's springs exactly, and a hub's springs pull it less per tick against its repulsion and
 * gravity, so its static balance with them is not the CPU's. Scaling its whole step instead would keep
 * that balance, but it slows the hub against every force within the solve's fixed ticks, and it landed
 * no nearer the CPU layout (the float64 reference on `gpu-backend-integration`'s hub-heavy map: module
 * 2's hubs at 0.15 / 0.11 of its radius from its centre, against 0.32 / 0.33 relaxed this way and the
 * CPU's 0.54 / 0.55).
 * It reads only static data (weights and radii), so the solve folds it into the springs' CSR row weights
 * once and spends nothing on it per tick.
 */
export function nestedSpringScale(alpha0: number, share: number): number {
  const gain = alpha0 * share;
  return gain > NESTED_SPRING_GAIN_MAX ? NESTED_SPRING_GAIN_MAX / gain : 1;
}

/** The data of one batched nested solve — see the file header. */
export interface NestedSolverTopology {
  /** Solver slots: every tree node except the root. */
  readonly slotCount: number;
  /** Segments, one per module with at least one child: first slot and slot count. */
  readonly segStart: Uint32Array;
  readonly segCount: Uint32Array;
  /** Tree id of each segment's parent module. */
  readonly segModule: Uint32Array;
  /** Slot of each segment's parent module, −1 for the root's segment (the composition walks these up). */
  readonly segOwner: Int32Array;
  /** Each segment's starting alpha: 1, or {@link WARM_ALPHA} when its children are warm-seeded. */
  readonly segAlpha0: Float32Array;
  /** The collision grid's classes, lists, exact slots and buckets (segments above {@link EXACT_MAX} children). */
  readonly collision: CollisionPlan;
  /** Tree id of each slot's node. */
  readonly slotNode: Uint32Array;
  /** Slot of each tree node, −1 for the root. */
  readonly nodeSlot: Int32Array;
  /** Each slot's disc radius in its parent's unit disc. */
  readonly radius: Float32Array;
  /** Each slot's seed position in its parent's unit disc, interleaved `[x, y, …]`. */
  readonly seed: Float32Array;
  /**
   * The sibling links as the springs' rows in slot ids, ready to upload (#381). Each entry carries its link's
   * weight times its row's slot's relaxation ω ∈ (0, 1] ({@link nestedSpringScale}): 1 for every slot within
   * {@link NESTED_SPRING_GAIN_MAX}, so only hubs differ from the CPU's springs.
   */
  readonly springs: SpringRows;
  /** Composition depth: the longest chain of segments from the root's down to a leaf's. */
  readonly depth: number;
  /** Leaves (tree ids `0 … leafCount − 1`) and tree nodes. */
  readonly leafCount: number;
  readonly treeSize: number;
  /** The root module's tree id. */
  readonly root: number;
  /** Ticks of the solve (every segment runs all of them, as each CPU module does). */
  readonly iterations: number;
  /** The root disc's radius and centre, in world units: `(0, 0)` unless a warm start is placed by its seed. */
  readonly rootRadius: number;
  readonly rootX: number;
  readonly rootY: number;
  /**
   * A warm start's placement (#328): the known leaves' centroid `(tx, ty)` and RMS spread in the
   * initial positions, which the result is placed over — or `null` for a cold layout, and for a warm start
   * placed by its seed (`params.placeBy: "seed"`, #454), whose root disc ({@link rootX}, {@link rootY},
   * {@link rootRadius}) already places every frame.
   */
  readonly place: { readonly tx: number; readonly ty: number; readonly spread: number } | null;
  /**
   * A warm start placed by its seed (#454): the seed's leaf positions, placed — the frame the solve starts
   * from, known before it runs (`2 · leaves` floats) — or `null`. A followed stream eases toward it at once.
   */
  readonly seedFrame: Float32Array | null;
}

/**
 * Build the batched GPU solve of `topo` under `params` (the worker's {@link NestedLayoutParams}): the
 * slots, segments, per-slot radii and seeds, links and composition data — see the file header. Throws
 * when the topology has no root module (as `nestedLayout` does).
 */
export function nestedSolverTopology(topo: NestedLayoutTopology, params: NestedLayoutParams = {}): NestedSolverTopology {
  const { size, leafCount, childOffset, children, parent } = topo;
  const iterations = Math.max(1, params.iterations ?? 100);
  const packing = params.packing ?? 0.45;
  const { weight, root } = subtreeWeights(topo, params.size);
  const warm = params.initial ? warmStart(topo, params.initial, root) : null;

  // Depth of every tree node, top-down: a parent has a higher id than its children.
  const depth = new Uint32Array(size);
  for (let g = size - 1; g >= 0; g--) {
    const p = parent[g] ?? -1;
    if (p >= 0) depth[g] = (depth[p] ?? 0) + 1;
  }

  // Segments: every module with a child, sorted by (depth, id) — each depth's slots are contiguous.
  const modules: number[] = [];
  for (let g = leafCount; g < size; g++) if ((childOffset[g + 1] ?? 0) > (childOffset[g] ?? 0)) modules.push(g);
  modules.sort((a, b) => (depth[a] ?? 0) - (depth[b] ?? 0) || a - b);
  const segments = modules.length;
  const segStart = new Uint32Array(segments);
  const segCount = new Uint32Array(segments);
  const segModule = new Uint32Array(segments);
  const segOwner = new Int32Array(segments);
  const segAlpha0 = new Float32Array(segments);
  const slotCount = size - 1;
  const slotNode = new Uint32Array(slotCount);
  const nodeSlot = new Int32Array(size).fill(-1);
  const radius = new Float32Array(slotCount);
  const seed = new Float32Array(2 * slotCount);
  const springScale = new Float32Array(slotCount).fill(1);

  let slot = 0;
  let maxDepth = 0;
  modules.forEach((g, s) => {
    const start = childOffset[g] ?? 0;
    const end = childOffset[g + 1] ?? 0;
    segStart[s] = slot;
    segCount[s] = end - start;
    segModule[s] = g;
    maxDepth = Math.max(maxDepth, (depth[g] ?? 0) + 1);
    for (let c = start; c < end; c++) {
      const node = children[c] ?? 0;
      slotNode[slot] = node;
      nodeSlot[node] = slot;
      slot++;
    }
  });
  if (slot !== slotCount) {
    throw new Error(`nestedSolverTopology: the tree's segments hold ${slot} children, not its ${slotCount} non-root nodes`);
  }
  modules.forEach((g, s) => {
    segOwner[s] = nodeSlot[g] ?? -1;
  });

  // Per segment: the CPU's own module setup (radii, seed, links), copied into slot order.
  const scratch = new Scratch();
  const linkSource: number[] = [];
  const linkTarget: number[] = [];
  const linkWeight: number[] = [];
  let share = new Float64Array(0);
  // A warm start placed by its seed (#454): each module's seed discs, recorded from its setup as it goes.
  const seeded = warm && params.placeBy === "seed" ? seedDiscs(size) : null;
  modules.forEach((g, s) => {
    const start = childOffset[g] ?? 0;
    const end = childOffset[g + 1] ?? 0;
    const k = end - start;
    const base = segStart[s] ?? 0;
    segAlpha0[s] = 1;
    if (k === 1) {
      if (seeded) recordSeedDiscs(topo, start, end, scratch, seeded);
      return; // FROZEN: radius and seed stay 0, no links
    }
    const setup = setupModule(topo, g, start, end, weight, packing, scratch, warm);
    if (seeded) recordSeedDiscs(topo, start, end, scratch, seeded);
    segAlpha0[s] = setup.seeded ? WARM_ALPHA : 1;
    if (share.length < k) share = new Float64Array(k);
    for (let i = 0; i < k; i++) {
      radius[base + i] = scratch.rad[i] ?? 0;
      seed[2 * (base + i)] = scratch.x[i] ?? 0;
      seed[2 * (base + i) + 1] = scratch.y[i] ?? 0;
    }
    // Each child's summed link share D (`share`, k entries), then its spring relaxation.
    share.fill(0, 0, k);
    for (let l = 0; l < setup.la.length; l++) {
      const a = setup.la[l] ?? 0;
      const b = setup.lb[l] ?? 0;
      const w = setup.lw[l] ?? 0;
      linkSource.push(base + a);
      linkTarget.push(base + b);
      linkWeight.push(w);
      const ma = (scratch.rad[a] ?? 0) ** 2;
      const mb = (scratch.rad[b] ?? 0) ** 2;
      share[a] = (share[a] ?? 0) + (0.5 * w * mb) / (ma + mb);
      share[b] = (share[b] ?? 0) + (0.5 * w * ma) / (ma + mb);
    }
    const alpha0 = segAlpha0[s] ?? 1;
    for (let i = 0; i < k; i++) springScale[base + i] = nestedSpringScale(alpha0, share[i] ?? 0);
  });

  // The root disc: a cold map's at the origin; a warm seed's where it places the seed over the current map.
  let root0 = { x: 0, y: 0, radius: params.radius ?? 10 * Math.sqrt(leafCount) };
  const seedFrame = seeded && warm ? new Float32Array(2 * leafCount) : null;
  if (seeded && warm && seedFrame) {
    root0 = new SeededFrames(size, seeded).rootDisc(topo, root, root0.radius, warm, params.radius === undefined, seedFrame);
  }
  return {
    slotCount,
    segStart,
    segCount,
    segModule,
    segOwner,
    segAlpha0,
    collision: collisionPlan(radius, segStart, segCount, EXACT_MAX, NESTED.PAD),
    slotNode,
    nodeSlot,
    radius,
    seed,
    springs: springRows(
      {
        nodeCount: slotCount,
        edgeCount: linkSource.length,
        source: Uint32Array.from(linkSource),
        target: Uint32Array.from(linkTarget),
        springWeight: Float32Array.from(linkWeight),
      },
      springScale,
    ),
    depth: maxDepth,
    leafCount,
    treeSize: size,
    root,
    iterations,
    rootRadius: root0.radius,
    rootX: root0.x,
    rootY: root0.y,
    place: warm && !seeded ? { tx: warm.ox[root] ?? 0, ty: warm.oy[root] ?? 0, spread: warm.spread } : null,
    seedFrame,
  };
}

/** The typed arrays of a {@link NestedSolverTopology} — the buffers a worker transfers when it posts one. */
export function nestedSolverBuffers(t: NestedSolverTopology): ArrayBuffer[] {
  const c = t.collision;
  const arrays = [
    t.segStart, t.segCount, t.segModule, t.segOwner, t.segAlpha0, t.slotNode, t.nodeSlot, t.radius, t.seed,
    t.springs.offsets, t.springs.neighbors, t.springs.hubs.table,
    c.slotCollide, c.items, c.segCellSide, c.segClasses, c.segList, c.segBucketBase, c.segBucketMask, c.segSubBase,
    c.binnedSlots, c.slotWork,
  ];
  if (t.springs.weights) arrays.push(t.springs.weights);
  if (t.seedFrame) arrays.push(t.seedFrame);
  const buffers: ArrayBuffer[] = [];
  for (const a of arrays) if (a.buffer instanceof ArrayBuffer) buffers.push(a.buffer);
  return buffers;
}

/**
 * The layout result of a GPU solve, in the CPU `nestedLayout`'s shape: `positions` (the composed leaf
 * positions, `2 · leaves` floats, adopted — not copied) and every tree node's disc from `discs` (`(cx, cy,
 * r, 0)` per module, as the composition packs them; a leaf's disc is its position with radius 0). A warm
 * start (`topo.place`) is then placed over the current map — the known leaves of `initial` (finite
 * coordinates) keep their centroid and, unless the root radius was given (`rescale` false), their RMS
 * spread — in float64 on the CPU, as the CPU layout does (#328). O(tree size + leaves).
 */
export function nestedSolverResult(
  topo: Pick<NestedSolverTopology, "treeSize" | "leafCount" | "place">,
  positions: Float32Array,
  discs: Float32Array,
  initial: ArrayLike<number> | undefined,
  rescale: boolean,
): NestedLayoutResult {
  const { treeSize, leafCount } = topo;
  const cx = new Float32Array(treeSize);
  const cy = new Float32Array(treeSize);
  const r = new Float32Array(treeSize);
  for (let i = 0; i < leafCount; i++) {
    cx[i] = positions[2 * i] ?? 0;
    cy[i] = positions[2 * i + 1] ?? 0;
  }
  for (let m = 0; m < treeSize - leafCount; m++) {
    cx[leafCount + m] = discs[4 * m] ?? 0;
    cy[leafCount + m] = discs[4 * m + 1] ?? 0;
    r[leafCount + m] = discs[4 * m + 2] ?? 0;
  }
  if (topo.place && initial) {
    const known = new Uint8Array(leafCount);
    for (let i = 0; i < leafCount; i++) {
      known[i] = Number.isFinite(initial[2 * i] ?? Number.NaN) && Number.isFinite(initial[2 * i + 1] ?? Number.NaN) ? 1 : 0;
    }
    placeOver({ size: treeSize, leafCount }, known, topo.place, rescale, positions, cx, cy, r);
  }
  return { positions, cx, cy, r };
}
