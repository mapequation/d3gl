import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";

// Browser-mode suites for the GPU / DOM / React modules. The CPU modules test
// in Node via the root vitest config; these *.browser.test.{ts,tsx} run only
// here, in headless Chromium.

// Wall-clock budget multiplier for slow environments (the CI browser perf tier
// runs on shared runners under SwiftShader software GL — see #247 and
// src/__tests__/perf-budget.ts). Unset ⇒ 1 ⇒ local budgets/timeouts unchanged.
const rawScale = Number(process.env.PERF_BUDGET_SCALE);
const budgetScale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;

// A hardware-GPU run (`PERF_REAL_GPU=1`, #392) asks Chromium for the GPU: headless Chromium otherwise falls back to
// SwiftShader on macOS, and `softwareRenderer()` fails the real-GPU guards. ANGLE's Metal backend on macOS (#542).
const realGpu = !["", "0", "false"].includes(process.env.PERF_REAL_GPU ?? "");
const realGpuArgs = ["--enable-gpu", "--ignore-gpu-blocklist", ...(process.platform === "darwin" ? ["--use-angle=metal"] : [])];

// A test that needs `SharedArrayBuffer` (the layout worker's shared-memory transport) needs a cross-origin
// isolated page (#298). Name it `*-isolated.browser.test.ts` and the `isolated` project below serves it on one;
// every other file keeps an ordinary page, where the worker copies positions into its messages. The includes
// split the files: a project with an `exclude` of its own ignores `--exclude` on the command line, which
// `scripts/luma-latest-browser.sh` leaves the perf guards out with.
const ISOLATED = "src/**/*-isolated.browser.test.{ts,tsx}";
const ORDINARY = "src/**/!(*-isolated).browser.test.{ts,tsx}";

export default defineConfig({
  oxc: { transform: { react: {} } },
  // Substituted into test sources at transform time (the __D3GL_VERSION__
  // pattern) so browser-side perf guards can scale their wall-clock ceilings
  // via src/__tests__/perf-budget.ts.
  define: {
    __PERF_BUDGET_SCALE__: JSON.stringify(String(budgetScale)),
    // Fixture scale for the browser guards (#262). Separate from the node tier's PERF_N:
    // CI renders under SwiftShader software GL, so the browser tier picks its own N.
    // Unset ⇒ "" ⇒ each guard keeps its locally-calibrated default.
    __PERF_N__: JSON.stringify(process.env.PERF_BROWSER_N ?? ""),
    // Set by a browser tier that runs on a hardware GPU (#392): guards whose wall-clock comparison only
    // means something on a real GPU (not on SwiftShader, whose rendering competes with the page's workers
    // for the runner's CPUs) assert it only then. Unset ⇒ "" ⇒ they assert their deterministic counts only.
    __PERF_REAL_GPU__: JSON.stringify(process.env.PERF_REAL_GPU ?? ""),
  },
  test: {
    projects: [
      {
        extends: true,
        test: { name: "ordinary", include: [ORDINARY] },
      },
      {
        extends: true,
        server: { headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" } },
        test: { name: "isolated", include: [ISOLATED] },
      },
    ],
    // Bound the in-test / hook / global-teardown phases so a stalled WebGL
    // device or a browser that won't close fails fast instead of hanging.
    // The wall-clock watchdog in scripts/run-browser-tests.mjs covers the
    // phases Vitest itself can't time out (browser launch, vite optimizer).
    // These scale with the budget multiplier — software GL is slower at
    // everything, not just the sweeps the guards assert on.
    testTimeout: 20_000 * budgetScale,
    hookTimeout: 20_000 * budgetScale,
    teardownTimeout: 15_000 * budgetScale,
    browser: {
      enabled: true,
      provider: playwright(realGpu ? { launchOptions: { args: realGpuArgs } } : undefined),
      headless: true,
      // The recurring hang is the browser launching but never connecting back
      // (run sits at "Test Files 0 passed (N)" forever). Bound that phase so it
      // fails with a clear connection error instead of climbing indefinitely.
      connectTimeout: 30_000,
      // No screenshot of a failed test (#480). The guards draw without waiting for the GPU, so under
      // SwiftShader minutes of queued draws can still be pending when an assertion fails, and the
      // screenshot waits for all of them: a failing guard sat silent until the watchdog killed it,
      // where its passing run takes seconds. CI keeps no screenshots, and the failure is reported
      // with its message either way. (Only this config can turn it off: vitest's CLI ignores
      // `--browser.screenshotFailures`.)
      screenshotFailures: false,
      instances: [{ browser: "chromium" }],
    },
  },
});
