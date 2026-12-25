/**
 * Every GPU layout fragment shader that uses integers declares `precision highp int` (#383). A fragment shader's
 * default is `mediump int`, which guarantees 16 bits only: a slot id or a count above 32,767 may wrap on a device
 * that takes it literally. No device the browser tests run on does (ANGLE Metal and SwiftShader compute in 32 bits),
 * so the sources are what is checked: the programs the layouts list (`gpu-startup.browser.test.ts` holds those lists
 * equal to what the layouts link), over the variants whose sources differ, with the preambles they include.
 */
import { describe, expect, it } from "vitest";
import { packPositionsProgram, packStatsProgram } from "../passes/readback-pack.js";
import { blendProbeProgram } from "../device-probe.js";
import { GpuForceLayout } from "../gpu-force-layout.js";
import { GpuNestedLayout, nestedLayoutPlan } from "../gpu-nested-layout.js";
import { SPRING_CHUNK } from "../hub-chunks.js";
import { nestedSolverTopology } from "../nested-topology.js";
import { uniquePrograms, type LayoutProgram } from "../programs.js";
import { buildGraph } from "../../graph.js";
import type { ModuleSprings } from "../../module-springs.js";
import { threeLevel, topo } from "../../__tests__/nested-fixtures.js";

const NODES = 400;

/** Two modules of 200 leaves under one root, with a spring between them. */
function twoModuleSprings(): ModuleSprings {
  const root = NODES + 2;
  const parent = Int32Array.from({ length: root + 1 }, (_, g) => (g === root ? -1 : g >= NODES ? root : g < NODES / 2 ? NODES : NODES + 1));
  return { leafCount: NODES, parent, source: Uint32Array.of(NODES), target: Uint32Array.of(NODES + 1), weight: Float32Array.of(1) };
}

/** Every program the GPU layouts, their readback and the probe link, over the source variants. */
function layoutPrograms(): LayoutProgram[] {
  const leaves = SPRING_CHUNK + 20; // node 0 is a hub row, so the hub chunk pass is listed
  const star = buildGraph({
    nodeCount: NODES,
    source: Array.from({ length: leaves }, () => 0),
    target: Array.from({ length: leaves }, (_, i) => i + 1),
  });
  const pair = buildGraph({ nodeCount: NODES, source: [0], target: [1] });
  const plan = nestedLayoutPlan(nestedSolverTopology(topo(threeLevel(6, 8, 40)), { iterations: 20 }));
  return uniquePrograms([
    blendProbeProgram(),
    packPositionsProgram(),
    packStatsProgram(),
    ...GpuForceLayout.programs(star, { repulsionMode: "allpairs" }),
    ...GpuForceLayout.programs({ ...star, springWeight: new Float32Array(leaves).fill(0.5), moduleSprings: twoModuleSprings() }, { repulsionMode: "pyramid" }),
    ...GpuForceLayout.programs(star, { repulsionMode: "pyramid", multilevel: true }),
    ...GpuForceLayout.programs(pair, { segments: [{ start: 0, count: 20 }, { start: 20, count: NODES - 20 }], exactMax: 32 }),
    ...GpuNestedLayout.programs(plan, { collisionStats: true }),
  ]);
}

/** Whether `fs` uses an integer type, comments and precision statements aside. */
function usesIntegers(fs: string): boolean {
  const code = fs.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, "").replace(/\bprecision\s+\w+\s+\w+\s*;/g, "");
  return /\b(?:u?int|[iu]vec[234]|[iu]sampler\w+)\b/.test(code);
}

describe("GPU layout fragment shaders: integer precision (#383)", () => {
  it("every fragment shader that uses integers declares precision highp int", () => {
    const integer = layoutPrograms().filter((program) => usesIntegers(program.fs));
    expect(integer.length).toBeGreaterThan(20);
    const missing = integer.filter((program) => !/^\s*precision\s+highp\s+int\s*;/m.test(program.fs));
    // A shader is named by its uniforms and outputs.
    expect(missing.map(({ fs }) => (fs.match(/\b[uo]_\w+(?=;)/g) ?? []).join(" "))).toEqual([]);
  });
});
