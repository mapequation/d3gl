import { describe, it, expect } from "vitest";
import { PERF_GUARDS, suiteArgs } from "../../scripts/perf-guards.mjs";

/** What `test:browser` hands vitest (#384): a guard's wall-clock ceilings are asserted only in a run of its own. */
describe("browser suite selection", () => {
  const excluded = ["--exclude", PERF_GUARDS];

  it("leaves the perf guards out of a run of the suite, a directory or an ordinary file", () => {
    expect(suiteArgs([])).toEqual(excluded);
    for (const filter of ["src/network/gpu/__tests__", "src/network/gpu/__tests__/gpu-pyramid", "src/network/gpu/__tests__/gpu-pyramid.browser.test.ts"]) {
      expect(suiteArgs([filter])).toEqual([filter, ...excluded]);
    }
  });

  it("runs a perf guard whose own path is given", () => {
    for (const guard of ["src/network/gpu/__tests__/gpu-pyramid-perf.browser.test.ts", "./src/react/perf.browser.test.tsx"]) {
      expect(suiteArgs([guard, "--reporter=dot"])).toEqual([guard, "--reporter=dot"]);
    }
  });
});
