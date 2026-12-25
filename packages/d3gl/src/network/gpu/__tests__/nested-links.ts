/**
 * The sibling links a batched nested solve (`nestedSolverTopology`, #355) springs over, in slot ids and
 * before the per-slot relaxation: collected here from the CPU's own `setupModule`, module by module, as an
 * independent check of the solve's spring rows and as the rows of an unrelaxed control. Test helper only.
 */
import { Scratch, setupModule, subtreeWeights, type NestedLayoutTopology } from "../../nested-layout.js";
import type { NestedSolverTopology } from "../nested-topology.js";
import type { SpringEdges } from "../spring-rows.js";

/** Links in slot ids, and each slot's summed link share `D_i = ½ · Σ_j w_ij · r_j² / (r_i² + r_j²)`. */
export interface NestedLinks extends SpringEdges {
  readonly springWeight: Float32Array;
  readonly share: Float64Array;
}

/** The links of `solver`'s segments over `tree` with leaf sizes `size`, laid out at its slots. */
export function nestedLinks(tree: NestedLayoutTopology, solver: NestedSolverTopology, size?: ArrayLike<number>): NestedLinks {
  const { weight } = subtreeWeights(tree, size);
  const scratch = new Scratch();
  const source: number[] = [];
  const target: number[] = [];
  const springWeight: number[] = [];
  const share = new Float64Array(solver.slotCount);
  solver.segModule.forEach((g, s) => {
    if ((solver.segCount[s] ?? 0) < 2) return;
    const setup = setupModule(tree, g, tree.childOffset[g] ?? 0, tree.childOffset[g + 1] ?? 0, weight, 0.45, scratch, null);
    const base = solver.segStart[s] ?? 0;
    setup.la.forEach((a, l) => {
      const b = setup.lb[l] ?? 0;
      const w = setup.lw[l] ?? 0;
      source.push(base + a);
      target.push(base + b);
      springWeight.push(w);
      const ma = (scratch.rad[a] ?? 0) ** 2;
      const mb = (scratch.rad[b] ?? 0) ** 2;
      share[base + a] = (share[base + a] ?? 0) + (0.5 * w * mb) / (ma + mb);
      share[base + b] = (share[base + b] ?? 0) + (0.5 * w * ma) / (ma + mb);
    });
  });
  return {
    nodeCount: solver.slotCount,
    edgeCount: source.length,
    source: Uint32Array.from(source),
    target: Uint32Array.from(target),
    springWeight: Float32Array.from(springWeight),
    share,
  };
}
