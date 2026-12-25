/**
 * The layout worker's own messages (#399), node: the worker module runs here against a stand-in for its
 * global scope whose `postMessage` is a `structuredClone` with the message's transfer list — so a transferred
 * buffer is detached on the worker's side exactly as in a browser, and everything the worker does afterwards
 * (the seed, each frame's refit, the settled crowding) runs without it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildHierarchy } from "../coarsen.js";
import { buildGraph, type NetworkGraph } from "../graph.js";
import { computeLODCrowding, computeLODPositions, crowdingOptionsOf, flattenHierarchyToTopology, lodTreeFromTopology } from "../lod.js";
import type { LODTopologyMessage, MainToWorker, ProgressMessage, StartMessage, WorkerToMain } from "../worker-protocol.js";

/** What the worker posted: its own object (`sent`, detached where transferred) and what arrived (`received`). */
interface Post {
  sent: WorkerToMain;
  received: WorkerToMain;
}

/** Load a fresh layout worker, start it on `start`, and collect its posts until it reports `done`. */
async function runWorker(start: StartMessage): Promise<Post[]> {
  const posts: Post[] = [];
  let deliver: ((e: { data: MainToWorker }) => void) | undefined;
  const settled = new Promise<void>((resolve) => {
    vi.stubGlobal("addEventListener", (_type: string, listener: (e: { data: MainToWorker }) => void) => {
      deliver = listener;
    });
    vi.stubGlobal("postMessage", (sent: WorkerToMain, options?: StructuredSerializeOptions) => {
      posts.push({ sent, received: structuredClone(sent, options) });
      if (sent.type === "done") resolve();
    });
  });
  vi.resetModules();
  await import("../layout-worker.js");
  if (!deliver) throw new Error("the worker listens for no message");
  deliver({ data: start });
  await settled;
  return posts;
}

/** A ring with deterministic chords: it coarsens over several levels. */
function clustered(n: number): NetworkGraph {
  const source: number[] = [];
  const target: number[] = [];
  for (let i = 0; i < n; i++) {
    source.push(i, i);
    target.push((i + 1) % n, (i * 7 + 3) % n);
  }
  return buildGraph({ nodeCount: n, source, target });
}

describe("the worker backend's LOD topology (#399)", () => {
  afterEach(() => vi.unstubAllGlobals());

  const n = 1500;
  const g = clustered(n);
  const radii = Float32Array.from({ length: n }, (_, i) => 1 + (i % 6));
  const crowding = { screenSized: true };
  const expected = flattenHierarchyToTopology(buildHierarchy(g), n, g);

  it.each(["copy", "shared"] as const)("is transferred, not cloned, and nothing after it needs it (%s mode)", async (mode) => {
    const sharedPositions = mode === "shared" ? new SharedArrayBuffer(8 * n) : undefined;
    const posts = await runWorker({
      type: "start",
      nodeCount: n,
      source: g.source,
      target: g.target,
      weight: g.weight,
      sharedPositions,
      width: 400,
      height: 400,
      iterations: 5,
      frameEvery: 1,
      multilevel: true,
      lod: true,
      lodSizing: { radii, crowding },
    });
    const isTopology = (m: WorkerToMain): m is LODTopologyMessage => m.type === "lod-topology";
    const isDone = (m: WorkerToMain): m is ProgressMessage => m.type === "done";
    const sent = posts.map((p) => p.sent).find(isTopology);
    const received = posts.map((p) => p.received).find(isTopology);
    const done = posts.map((p) => p.received).find(isDone);
    if (!sent || !received || !done) throw new Error("the worker posted no topology or no done");

    // The main thread's tree is the one the hierarchy flattens to; the worker's buffers moved there.
    expect(received.topology.levelCount).toBeGreaterThan(3);
    expect(received.topology).toEqual(expected);
    const cloned = Object.entries(sent.topology).filter(([, v]) => ArrayBuffer.isView(v) && v.byteLength > 0);
    expect(cloned.map(([name]) => name), "arrays the worker still holds: cloned, not transferred").toEqual([]);

    // The seed, five refits and the settled crowding ran after the transfer: the last frame's geometry is a
    // main-thread refit and crowding pass over the same positions.
    const positions = sharedPositions ? new Float32Array(sharedPositions) : done.positions;
    const geometry = received.sharedGeometry ? new Float32Array(received.sharedGeometry) : done.geometry;
    if (!positions || !geometry) throw new Error("no settled positions or geometry");
    const want = lodTreeFromTopology(expected);
    computeLODPositions(want, positions);
    want.radius.set(radii);
    computeLODCrowding(want, crowdingOptionsOf(want, crowding));
    const { size } = expected;
    expect(geometry.subarray(0, size)).toEqual(want.cx);
    expect(geometry.subarray(size, 2 * size)).toEqual(want.cy);
    expect(geometry.subarray(2 * size, 3 * size)).toEqual(want.extent);
    expect(geometry.subarray(3 * size)).toEqual(want.clearZoom);
    expect(want.clearZoom.subarray(n).some((z) => z < Infinity)).toBe(true); // not vacuous
  });
});
