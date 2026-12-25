import { buildGraph } from "../../graph.js";
import type { LayoutGraph } from "../../force.js";

/** Minimal seeded LCG PRNG — self-contained, no deps. */
export function makePrng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = Math.imul(1664525, s) + 1013904223;
    return (s >>> 0) / 0x100000000;
  };
}

/**
 * Build a graph of `count` nodes with random positions in a `spread`-wide box and
 * a sparse random edge set (~1 edge per node: a valid CSR needs some structure).
 */
export function makeRandomGraph(count: number, spread: number, seed: number): LayoutGraph {
  const rng = makePrng(seed);
  const src: number[] = [];
  const tgt: number[] = [];
  for (let i = 0; i < count; i++) {
    src.push(i);
    tgt.push(Math.floor(rng() * count));
  }
  const g = buildGraph({ nodeCount: count, source: src, target: tgt });
  for (let i = 0; i < count; i++) {
    g.positions[i * 2] = (rng() - 0.5) * spread;
    g.positions[i * 2 + 1] = (rng() - 0.5) * spread;
  }
  return g;
}
