import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// The browser config splits its files over two vitest projects (#298). The weekly luma.gl check runs that suite with
// `--exclude` to leave the perf guards out, so the flag has to reach both projects. Lists the files; starts no browser.
it("the browser suite's projects both follow --exclude", { timeout: 60_000 }, () => {
  const packageDir = fileURLToPath(new URL("../..", import.meta.url));
  const args = ["exec", "vitest", "list", "--config", "vitest.config.ts", "--filesOnly", "--json"];
  const list = (...exclude: string[]): string[] => {
    const out = execFileSync("pnpm", [...args, ...exclude.flatMap((e) => ["--exclude", e])], { cwd: packageDir, encoding: "utf8" });
    const files: { file: string }[] = JSON.parse(out);
    return files.map((f) => f.file).sort();
  };

  const excluded = /(-perf|\/worker-layout-isolated)\.browser\.test\.ts$/;
  const all = list();
  expect(all.filter((f) => excluded.test(f)).length).toBeGreaterThan(1);
  expect(new Set(all).size).toBe(all.length); // each file runs in one project
  expect(list("**/*-perf.browser.test.ts", "**/worker-layout-isolated.browser.test.ts")).toEqual(all.filter((f) => !excluded.test(f)));
});
