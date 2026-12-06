// What CI runs for a change (.github/scripts/plan.ts) and how the test files are split
// (.github/scripts/run-tests.ts). The rule to keep: when in doubt, everything runs.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { plan } from "../.github/scripts/plan";
import { batches, isStudioTest } from "../.github/scripts/run-tests";

const ROOT = join(import.meta.dir, "..");

test("notes alone need no test and no build", () => {
  expect(plan(["docs/spec.md", "README.md", "CLAUDE.md", "docs/decisions/2026-12-05-looks.md"])).toEqual({ build: false, tests: "none" });
});

test("a change to the site alone gets the quick tests and a build", () => {
  for (const p of ["site/data/hours.yml", "site/content/en/index.md", "site/photos/bar.jpg", "site/templates/sections/hero.liquid", "site/assets/css/site.css", "site/data/tokens.json"]) expect([p, plan([p])]).toEqual([p, { build: true, tests: "site" }]);
  expect(plan(["site/assets/css/site.css", "test/site.test.ts", "test/live-content.test.ts", "docs/spec.md"])).toEqual({ build: true, tests: "site" });
});

test("code, the Studio, workflows, packages and unknown paths get every test", () => {
  for (const p of ["src/render.ts", "src/studio/follow.ts", "src/studio/CHANGELOG.md", "app/Studio.swift", "tools/translate.swift", "scripts/add-photo.ts", "package.json", "bun.lock", ".github/workflows/deploy.yml", ".github/scripts/plan.ts", "something/new.txt", "notes.md", "site/../src/render.ts", "docs/../package.json"]) {
    expect([p, plan([p])]).toEqual([p, { build: true, tests: "all" }]);
    expect([p, plan(["site/data/hours.yml", "docs/spec.md", p])]).toEqual([p, { build: true, tests: "all" }]);
  }
});

test("tests and their frozen content get every test, and no build when nothing else changed", () => {
  expect(plan(["test/follow.test.ts"])).toEqual({ build: false, tests: "all" });
  expect(plan(["test/fixture/site/content/en/index.md", "docs/spec.md"])).toEqual({ build: false, tests: "all" });
  expect(plan(["test/fixture/site/content/en/index.md", "site/content/en/index.md"])).toEqual({ build: true, tests: "all" });
});

test("no paths at all is doubt: everything runs", () => {
  expect(plan([])).toEqual({ build: true, tests: "all" });
  expect(plan(["", "  "])).toEqual({ build: true, tests: "all" });
  expect(plan([" docs/spec.md ", ""])).toEqual({ build: false, tests: "none" });
});

test("the test files are split into the quick ones together and each Studio file alone", () => {
  const names = ["when.test.ts", "studio.test.ts", "frozen.ts", "site.test.ts", "follow.test.ts", "studio-content.test.ts", "update.test.ts", "fixture"];
  expect(batches(names, "site")).toEqual([["site.test.ts", "when.test.ts"]]);
  expect(batches(names, "all")).toEqual([["site.test.ts", "when.test.ts"], ["follow.test.ts"], ["studio-content.test.ts"], ["studio.test.ts"], ["update.test.ts"]]);
});

test("every test file of the repository is in exactly one batch, and the Studio's are out of the quick ones", () => {
  const names = readdirSync(join(ROOT, "test"));
  const tests = names.filter((n) => n.endsWith(".test.ts")).sort();
  expect(batches(names, "all").flat().sort()).toEqual(tests);
  expect(batches(names, "site").flat().filter(isStudioTest)).toEqual([]);
  // A quick test file that starts the Studio server belongs with the slow ones.
  for (const name of batches(names, "site").flat()) {
    const code = readFileSync(join(ROOT, "test", name), "utf8");
    expect([name, /\bstartStudio\(/.test(code)]).toEqual([name, false]);
  }
});

test("the workflows run the tests through the plan, and the deploy runs none", () => {
  const read = (name: string) => readFileSync(join(ROOT, ".github", "workflows", name), "utf8");
  expect(read("preview.yml")).toContain("bun .github/scripts/plan.ts");
  expect(read("preview.yml")).toContain('bun .github/scripts/run-tests.ts "$TESTS"');
  expect(read("tests.yml")).toContain("bun .github/scripts/run-tests.ts all");
  for (const name of ["preview.yml", "deploy.yml", "tests.yml"]) expect([name, /^\s*(- )?run: bun test\b/m.test(read(name)) || /^\s+bun test\b/m.test(read(name))]).toEqual([name, false]);
  expect(read("deploy.yml")).not.toContain("run-tests");
});
