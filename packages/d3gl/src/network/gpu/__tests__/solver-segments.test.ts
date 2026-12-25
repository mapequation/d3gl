/**
 * The segment inputs of the solver passes are fixed at construction (#394): a many-segment pass without its
 * slot → segment texture must not typecheck, and no build or draw takes one. The assertions are types, so
 * `typecheck:test` is what checks them; running the file proves nothing more.
 */
import type { Texture } from "@luma.gl/core";
import { describe, expectTypeOf, it } from "vitest";
import type { CenteringInput, CenteringPass } from "../passes/centering.js";
import type { GridPyramid, PyramidBuildInput } from "../passes/grid-pyramid.js";
import type { RepulsionInput, RepulsionPass } from "../passes/repulsion.js";
import type { SegmentTable, SolverSegments } from "../segment-table.js";

describe("SolverSegments (#394)", () => {
  it("many segments need the slot → segment texture; one segment has none", () => {
    expectTypeOf<{ singleSegment: false; table: SegmentTable; slotSeg: Texture }>().toExtend<SolverSegments>();
    expectTypeOf<{ singleSegment: false; table: SegmentTable }>().not.toExtend<SolverSegments>();
    expectTypeOf<{ singleSegment: false; table: SegmentTable; slotSeg: null }>().not.toExtend<SolverSegments>();
    expectTypeOf<{ singleSegment: true; table: SegmentTable }>().toExtend<SolverSegments>();
  });

  it("every segment-reading solver pass takes them at construction", () => {
    expectTypeOf<ConstructorParameters<typeof GridPyramid>[1]>().toEqualTypeOf<SolverSegments>();
    expectTypeOf<ConstructorParameters<typeof RepulsionPass>[1]>().toEqualTypeOf<SolverSegments>();
    expectTypeOf<ConstructorParameters<typeof CenteringPass>[1]>().toEqualTypeOf<SolverSegments>();
  });

  it("no build or draw takes them again", () => {
    expectTypeOf<Extract<keyof PyramidBuildInput | keyof RepulsionInput | keyof CenteringInput, "slotSeg" | "segments">>().toBeNever();
  });
});
