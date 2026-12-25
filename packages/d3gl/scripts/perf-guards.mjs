// Which browser test files are perf guards, and when a browser run includes them (#384).
import { matchesGlob, normalize } from "node:path";

/** The names that make a browser test a perf guard: `*-perf.browser.test.ts(x)`, or a bare `perf.browser.test.ts(x)`. */
export const PERF_GUARDS = "**/{*-,}perf.browser.test.{ts,tsx}";

/**
 * The vitest arguments for a browser run. A guard's wall-clock ceilings only mean something when it has the machine
 * to itself, so a run of the suite or of a directory, whose files run beside each other, leaves the guards out. A run
 * that gives a guard's own path leaves none out; scripts/run-browser-perf-tier.mjs runs each guard that way.
 *
 * @param {string[]} args
 * @returns {string[]}
 */
export function suiteArgs(args) {
  return args.some((arg) => matchesGlob(normalize(arg), PERF_GUARDS)) ? args : [...args, "--exclude", PERF_GUARDS];
}
