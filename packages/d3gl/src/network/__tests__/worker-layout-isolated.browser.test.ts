import { afterEach, describe, expect, it, vi } from "vitest";
import { startWorkerLayout } from "../worker-transport.js";
import { ForceLayout, seedPositions } from "../force.js";
import { network } from "../network.js";
import { buildGraph } from "../graph.js";
import type { LODTree } from "../lod.js";
import type { MainToWorker, ProgressMessage, WorkerToMain } from "../worker-protocol.js";

/**
 * The layout worker's shared-memory transport, on a page that really is cross-origin isolated (#298): the
 * `isolated` project of vitest.config.ts serves this file. Each case fails if the run falls back to copying.
 */

const N = 40;
const SIZE = { width: 200, height: 200 };

function ring() {
  const source = Array.from({ length: N }, (_, i) => i);
  return buildGraph({ nodeCount: N, source, target: source.map((i) => (i + 1) % N) });
}

/** Both directions of the traffic with the real layout workers created from now on. */
function traffic() {
  const posted: MainToWorker[] = [];
  const received: WorkerToMain[] = [];
  class RecordedWorker extends Worker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      this.addEventListener("message", (e: MessageEvent<WorkerToMain>) => received.push(e.data));
    }
    override postMessage(message: MainToWorker): void {
      posted.push(message);
      super.postMessage(message);
    }
  }
  vi.stubGlobal("Worker", RecordedWorker);
  const frames = (): ProgressMessage[] => received.flatMap((m) => (m.type === "frame" || m.type === "done" ? [m] : []));
  return { posted, received, frames };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("shared-memory worker layout on a cross-origin isolated page (#298)", () => {
  it("the page is isolated", () => {
    expect(crossOriginIsolated).toBe(true);
  });

  it("positions arrive through the shared buffer: no frame carries them", async () => {
    const reference = ring();
    seedPositions(reference, SIZE.width, SIZE.height, { force: {} });
    new ForceLayout(reference).run(30, "hot");

    const { frames } = traffic();
    const g = ring();
    const handle = startWorkerLayout(g, { ...SIZE, iterations: 30, frameEvery: 1, multilevel: false }, () => {});
    await handle.settled;
    expect(handle.shared).toBe(true); // read after the run: a worker error would have turned it false
    handle.stop();

    expect(g.positions.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(frames().length).toBeGreaterThan(2);
    expect(frames().filter((m) => m.positions)).toEqual([]);
    // The worker's layout, not the disc this thread seeded the buffer with.
    expect(Array.from(g.positions)).toEqual(Array.from(reference.positions));
  });

  it("the LOD tree reads the worker's shared geometry: no message carries it", async () => {
    const { received, frames } = traffic();
    const g = ring();
    const trees: LODTree[] = [];
    const handle = startWorkerLayout(g, { ...SIZE, iterations: 30, frameEvery: 1, lod: true }, () => {}, (tree) => trees.push(tree));
    await handle.settled;
    expect(handle.shared).toBe(true);
    handle.stop();

    const topologies = received.filter((m) => m.type === "lod-topology");
    expect(topologies).toHaveLength(1);
    expect(topologies[0]?.sharedGeometry).toBeInstanceOf(SharedArrayBuffer);
    expect(trees).toHaveLength(1);
    const tree = trees[0];
    expect(tree?.cx.buffer).toBe(topologies[0]?.sharedGeometry); // bound to it, not a copy
    expect(tree?.size).toBeGreaterThan(N); // aggregates above the leaves
    expect(frames().filter((m) => m.geometry)).toEqual([]);
    // The worker's last refit: the leaves stand on the final positions.
    expect(Array.from(tree?.cx.subarray(0, N) ?? [])).toEqual(Array.from({ length: N }, (_, i) => g.positions[2 * i]));
    expect(Array.from(tree?.cy.subarray(0, N) ?? [])).toEqual(Array.from({ length: N }, (_, i) => g.positions[2 * i + 1]));
  });

  it("a pin sends ids only: the worker holds the node where the shared buffer has it", async () => {
    const { posted, frames } = traffic();
    const g = ring();
    const trees: LODTree[] = [];
    const handle = startWorkerLayout(g, { ...SIZE, iterations: 30, frameEvery: 1, lod: true }, () => {}, (tree) => trees.push(tree));
    await handle.settled;

    const X = Math.fround((g.positions[0] ?? 0) + 200);
    const Y = Math.fround((g.positions[1] ?? 0) + 100);
    const others = Array.from(g.positions.subarray(2));
    const before = frames().length;
    g.positions[0] = X;
    g.positions[1] = Y;
    handle.pin(Uint32Array.of(0), Float32Array.of(X, Y)); // positions passed as a drag does: the transport drops them
    await vi.waitFor(() => expect(frames().length).toBeGreaterThan(before + 3), { timeout: 5000 });
    expect(handle.shared).toBe(true);
    handle.stop();

    const pins = posted.filter((m) => m.type === "pin");
    expect(pins).toHaveLength(1);
    expect(pins[0]?.positions).toBeUndefined();
    // The worker refit the tree from the positions it reads, so it read the held node's from the shared buffer.
    expect([trees[0]?.cx[0], trees[0]?.cy[0]]).toEqual([X, Y]);
    expect([g.positions[0], g.positions[1]]).toEqual([X, Y]); // held while the rest reflowed
    expect(Array.from(g.positions.subarray(2))).not.toEqual(others);
  });

  it("the engine draws from the shared buffer what it draws from an ordinary one", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const net = network(host, { ...SIZE, backend: "webgl" });
    try {
      await net.whenReady();
      const g = ring();
      net.data(g);
      const unplaced = net.toPNG();
      net.layout({ backend: "worker", iterations: 30 });
      expect(net.layoutTransport).toBe("shared");
      await net.whenSettled();
      expect(net.layoutTransport).toBe("shared");
      expect(g.positions.buffer).toBeInstanceOf(SharedArrayBuffer);
      const shared = net.toPNG();
      expect(shared).not.toBe(unplaced);
      net.data({ ...g, positions: Float32Array.from(g.positions) });
      expect(net.toPNG()).toBe(shared);
    } finally {
      net.destroy();
      host.remove();
    }
  });
});
