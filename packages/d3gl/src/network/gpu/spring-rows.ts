/**
 * The GPU springs' rows (#350, #381) — the pure CPU half of `springs.ts`, node-testable and free of luma.gl,
 * so a layout worker can build them and transfer the arrays: the GPU solver then only uploads them.
 */
import type { LayoutGraph } from "../force.js";
import { buildCSR, type CSR } from "../graph.js";
import { buildHubChunks, type HubChunks } from "./hub-chunks.js";

/**
 * The edges {@link springRows} are built from: a layout graph's, or any weighted edge list (#455). A graph that
 * holds the CSR of these edges (`NetworkGraph.csr`, without weights) passes it along as `csr`.
 */
export type SpringEdges = Pick<LayoutGraph, "nodeCount" | "edgeCount" | "source" | "target" | "springWeight"> & {
  readonly csr?: Readonly<Pick<CSR, "offsets" | "neighbors">>;
};

/** What `GpuSprings` uploads: the symmetric CSR (per entry its weight, when the edges have weights) and its hub chunks. */
export interface SpringRows extends Readonly<Pick<CSR, "offsets" | "neighbors" | "weights">> {
  readonly hubs: HubChunks;
}

/**
 * The spring rows of `edges`: `buildCSR` inserts each edge in both endpoints' rows, so the GPU's gather
 * reproduces force.ts's per-edge springs (each edge pulls both endpoints), and {@link buildHubChunks} splits
 * the long rows. A `rowScale` (the nested solve's per-slot spring relaxation, `nestedSpringScale`) multiplies
 * every entry of node i's row by `rowScale[i]`: node i's own spring terms scale, its neighbours' terms toward
 * it do not. O(nodes + edges), once per topology — O(nodes) for unweighted edges that hold their CSR: its
 * arrays are the rows, shared and never written.
 */
export function springRows(edges: SpringEdges, rowScale?: Float32Array): SpringRows {
  const { csr, springWeight } = edges;
  const rows: Pick<SpringRows, "offsets" | "neighbors" | "weights"> =
    csr && !springWeight ? { offsets: csr.offsets, neighbors: csr.neighbors } : buildCSR(edges.nodeCount, edges.source, edges.target, springWeight);
  const { offsets, neighbors, weights } = rows;
  if (rowScale && weights) scaleRows(offsets, weights, rowScale);
  const hubs = buildHubChunks(offsets);
  return weights ? { offsets, neighbors, weights, hubs } : { offsets, neighbors, hubs };
}

/** In place: every entry of row i of a CSR (`offsets`, `weights`) times `scale[i]`. O(entries). */
function scaleRows(offsets: Uint32Array, weights: Float32Array, scale: Float32Array): void {
  for (let i = 0; i + 1 < offsets.length; i++) {
    const f = scale[i] ?? 1;
    if (f === 1) continue;
    for (let p = offsets[i] ?? 0; p < (offsets[i + 1] ?? 0); p++) weights[p] = (weights[p] ?? 0) * f;
  }
}
