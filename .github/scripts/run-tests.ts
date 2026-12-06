#!/usr/bin/env bun
// Runs the tests for CI: `bun .github/scripts/run-tests.ts site` or `... all`.
//   site  the quick tests in one go: every test file but the Studio's
//   all   the quick tests and each Studio test file, side by side, one process per file
// `bun test` runs the files one after another, and four of them (the Studio's: real git
// folders, a running server) take most of the time. Side by side the wait is the slowest
// file, not the sum. Each file's output is printed whole when it ends.
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
/** The Studio's test files, the slow ones. A new test file is quick until its name says otherwise. */
export const isStudioTest = (name: string) => /^(studio|follow|update)[a-z-]*\.test\.ts$/.test(name);

/** The processes to start: each entry is the list of test files one `bun test` gets. */
export function batches(names: string[], mode: string): string[][] {
  const tests = names.filter((n) => n.endsWith(".test.ts")).sort();
  const quick = tests.filter((n) => !isStudioTest(n));
  const out = quick.length ? [quick] : [];
  return mode === "site" ? out : [...out, ...tests.filter(isStudioTest).map((n) => [n])];
}

if (import.meta.main) {
  const mode = process.argv[2] ?? "all";
  if (mode !== "site" && mode !== "all") {
    console.error(`run-tests: "site" or "all", not "${mode}"`);
    process.exit(2);
  }
  const waiting = batches(readdirSync(join(ROOT, "test")), mode);
  const inActions = !!process.env.GITHUB_ACTIONS;
  const failed: string[] = [];
  const started = Date.now();
  const worker = async () => {
    for (let files = waiting.shift(); files; files = waiting.shift()) {
      const label = files.length > 1 ? `${files.length} quick test files` : files[0]!;
      const t0 = Date.now();
      const run = Bun.spawn(["bun", "test", ...files.map((f) => `./test/${f}`)], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
      const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
      const seconds = ((Date.now() - t0) / 1000).toFixed(1);
      const head = `${code === 0 ? "passed" : "FAILED"} in ${seconds} s: ${label}`;
      // A failed file is printed open, so the reason is on the page without a click.
      console.log(inActions && code === 0 ? `::group::${head}` : `\n== ${head}`);
      console.log((out + err).trimEnd());
      if (inActions && code === 0) console.log("::endgroup::");
      if (code !== 0) failed.push(label);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism(), waiting.length) }, worker));
  console.log(`\n${failed.length ? `FAILED: ${failed.join(", ")}` : "All tests passed"} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  if (failed.length) process.exit(1);
}
