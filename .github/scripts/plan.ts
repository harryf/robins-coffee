#!/usr/bin/env bun
// What a change needs from CI, worked out from the paths it touches. Used by both workflows:
//   git diff --name-only --no-renames origin/main...HEAD | bun .github/scripts/plan.ts
// prints `build=` and `tests=` lines for $GITHUB_OUTPUT.
//
// Why: the Studio's tests take most of the test time (real git folders, a running server),
// and until 6 Dec 2026 every change waited for them twice, a new opening time included.
//   tests=none  only notes for people changed: nothing to test
//   tests=site  only the site changed (content, templates, styles, its own tests): the quick
//               tests, which is everything but the Studio's
//   tests=all   anything else, and any path this file does not know
//   build=false nothing the built site is made from changed: no build, no preview, no deploy
// When in doubt the answer is the slow one. The workflow "Full tests" runs everything on
// every push to main, so a site change that breaks a Studio test still shows up, after the
// merge and not before it.
// This file imports nothing, like src/scope.ts.

export type Plan = { build: boolean; tests: "none" | "site" | "all" };

const climbs = (p: string) => p.split("/").includes("..");
/** Notes for people: no build and no test reads them. */
const isNote = (p: string) => !climbs(p) && (/^docs\/./.test(p) || /^(README|CLAUDE)\.md$/.test(p));
/** The site and the two test files that are about the site alone. */
const isSiteSide = (p: string) => !climbs(p) && (/^site\/./.test(p) || /^test\/(site|live-content)\.test\.ts$/.test(p));
/** Tests and their frozen content: they decide what is tested, never what is built. */
const isTestOnly = (p: string) => !climbs(p) && /^test\/./.test(p);

export function plan(paths: string[]): Plan {
  const files = paths.map((p) => p.trim()).filter(Boolean);
  if (!files.length) return { build: true, tests: "all" };
  if (files.every(isNote)) return { build: false, tests: "none" };
  const build = !files.every((p) => isNote(p) || isTestOnly(p));
  const tests = files.every((p) => isNote(p) || isSiteSide(p)) ? "site" : "all";
  return { build, tests };
}

if (import.meta.main) {
  const { build, tests } = plan((await Bun.stdin.text()).split("\n"));
  console.error(`This change: tests ${tests}, ${build ? "build the site" : "no build"}`);
  console.log(`build=${build}\ntests=${tests}`);
}
