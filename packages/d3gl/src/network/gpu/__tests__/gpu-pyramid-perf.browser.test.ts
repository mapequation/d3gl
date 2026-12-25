/**
 * Wall-clock guard for the GPU layout's Barnes-Hut repulsion: the grid-pyramid path is ≥3× faster than
 * the exact all-pairs path, at an N software GL can run (#384).
 *
 * It lives in the serial perf tier because a ratio of two wall-clock times only means something on a quiet
 * machine: beside other tests, at load average 17-32, it once read 2.82× with nothing regressed. The
 * deterministic half of the same property, the terms summed per node and how they grow with N, is asserted
 * by gpu-pyramid.browser.test.ts.
 */

import { describe, it, expect, beforeAll } from "vitest";
import type { Device } from "@luma.gl/core";
import { makeTestDevice } from "./_device.js";
import { makeRandomGraph } from "./_random-graph.js";
import { GpuForceLayout } from "../gpu-force-layout.js";
import type { LayoutGraph } from "../../force.js";

describe("GPU Barnes-Hut pyramid repulsion — speed against all-pairs", () => {
  let device: Device;
  beforeAll(async () => { device = await makeTestDevice(); });

  it("pyramid repulsion is ≥3× faster than all-pairs at a SwiftShader-feasible N", () => {
    // NOTE: browser tests run in headless Chromium on SwiftShader (software GL).
    // Absolute frame budgets ("1M under N ms") are NOT meaningful here, so this
    // asserts the RELATIVE O(n²)→O(n log n) crossover with a generous margin. N is
    // fixed, not taken from PERF_BROWSER_N: the all-pairs side is O(n²).
    //
    // Robustness: a SINGLE timing sample can catch all-pairs in an unusually fast
    // window (observed once: a lone sample gave 0.98× while isolated runs gave ~6×).
    // We therefore take the MINIMUM over several repeats per mode — the min reflects
    // the true compute cost with the least transient interference, the right
    // statistic for a lower-bound speedup claim — and interleave the two modes so
    // both see similar accumulated device state.
    const count = 16000; // feasible for SwiftShader; O(n²) all-pairs = 256M terms/tick
    const ticks = 3;
    const repeats = 3;
    const g = makeRandomGraph(count, 4000, 0xfeedface);
    const params = { repulsion: 200, attraction: 0.05, centering: 0.2, alpha: 0.05, theta: 0.7 };
    const out = new Float32Array(count * 2);

    const time = (mode: "allpairs" | "pyramid"): number => {
      const gg: LayoutGraph = {
        nodeCount: g.nodeCount,
        edgeCount: g.edgeCount,
        source: g.source,
        target: g.target,
        positions: g.positions.slice(),
      };
      const layout = new GpuForceLayout(device, gg, params, { repulsionMode: mode });
      // Warm-up tick (shader compile / first-use costs) excluded from timing.
      layout.runFrame(1);
      const t0 = performance.now();
      layout.runFrame(ticks);
      // Force GPU completion before stopping the clock (readback is a sync fence).
      layout.readPositions(out);
      const dt = performance.now() - t0;
      layout.destroy();
      return dt;
    };

    let tAll = Infinity, tBH = Infinity;
    for (let r = 0; r < repeats; r++) {
      tAll = Math.min(tAll, time("allpairs"));
      tBH = Math.min(tBH, time("pyramid"));
    }
    const speedup = tAll / tBH;
    console.log(`  N=${count} ${ticks} ticks (best of ${repeats}): allpairs=${tAll.toFixed(1)}ms pyramid=${tBH.toFixed(1)}ms speedup=${speedup.toFixed(2)}×`);

    expect(speedup).toBeGreaterThanOrEqual(3);
  });
});
