/** The springs' rows (#350, #381): built from an edge list, or taken from the CSR the graph already holds. */
import { describe, expect, it } from "vitest";
import { buildCSR, buildGraph } from "../../graph.js";
import { SPRING_CHUNK } from "../hub-chunks.js";
import { springRows } from "../spring-rows.js";

/** A hub longer than `SPRING_CHUNK`, with a self-link and a repeated edge, plus a chain over the leaves. */
function hubGraph(): ReturnType<typeof buildGraph> {
  const leaves = SPRING_CHUNK + 20;
  const source = [0, 1, 1];
  const target = [0, 2, 2];
  for (let i = 1; i <= leaves; i++) {
    source.push(0, i);
    target.push(i, Math.min(i + 1, leaves));
  }
  return buildGraph({ nodeCount: leaves + 1, source, target });
}

describe("springRows", () => {
  it("takes the CSR a graph holds instead of building it again, with the same rows", () => {
    const graph = hubGraph();
    const { nodeCount, edgeCount, source, target } = graph;
    const rows = springRows(graph);
    expect(rows.hubs.count).toBeGreaterThan(0);
    expect(rows).toEqual(springRows({ nodeCount, edgeCount, source, target }));
    expect(rows.offsets).toBe(graph.csr.offsets);
    expect(rows.neighbors).toBe(graph.csr.neighbors);
  });

  it("scatters the weights of a weighted graph, whose CSR carries none, and leaves that CSR alone", () => {
    const graph = hubGraph();
    const springWeight = Float32Array.from(graph.source, (_, e) => 0.5 + e);
    const before = graph.csr.neighbors.slice();
    const rows = springRows({ ...graph, springWeight }, new Float32Array(graph.nodeCount).fill(2));
    const built = buildCSR(graph.nodeCount, graph.source, graph.target, springWeight);
    expect(rows.weights).toEqual(built.weights?.map((w) => 2 * w));
    expect(rows.neighbors).toEqual(built.neighbors);
    expect(graph.csr.neighbors).toEqual(before);
    expect(graph.csr.weights).toBeUndefined();
  });
});
