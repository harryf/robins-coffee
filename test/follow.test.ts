// The follow step of the Studio (src/studio/follow.ts): the order of its steps and its
// refusals with fakes, then the real git path with a bare repository and two clones in a
// temp folder: "this Mac" runs the follow, "the other Mac" pushes to main.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inEditScope } from "../src/scope";
import type { FileChange } from "../src/studio/describe";
import { decide, follow, joinNote, noteLines, readNote, stampOf, type Bytes, type FollowGit, type KeptFile } from "../src/studio/follow";
import { KEPT_DIR, studioGit } from "../src/studio/git";
import { STRINGS } from "../src/studio/strings";

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Bytes) => (data ? new TextDecoder().decode(data) : null);
const NOW = new Date("2026-12-05T20:15:30Z");

// ---------- fakes ----------

type FakeFile = { base: string | null; ours: string | null; theirs: string | null; status: FileChange["status"] };
function fakeGit(start: { branch?: string; from?: string; to?: string; offline?: boolean; ancestor?: boolean; incoming?: string[]; files?: Record<string, FakeFile>; failAt?: string; merge?: FollowGit["mergeText"] } = {}) {
  const calls: string[] = [];
  const files = start.files ?? {};
  const step = (name: string) => {
    calls.push(name);
    if (start.failAt && name.startsWith(start.failAt)) throw new Error(`${start.failAt} went wrong`);
  };
  const git: FollowGit = {
    branch: async () => start.branch ?? "main",
    async fetchMain() {
      step("fetchMain");
      if (start.offline) throw new Error("could not resolve host");
    },
    head: async () => start.from ?? "aaaa",
    mainHead: async () => start.to ?? "bbbb",
    isAncestor: async () => start.ancestor ?? true,
    incoming: async () => start.incoming ?? Object.keys(files),
    uncommitted: async () => Object.entries(files).filter(([, f]) => f.ours !== f.base).map(([path, f]) => ({ path, status: f.status })),
    blobAt: async (commit, path) => { const f = files[path]; const v = commit === (start.to ?? "bbbb") ? f?.theirs : f?.base; return v == null ? null : bytes(v); },
    onDisk: async (path) => (files[path]?.ours == null ? null : bytes(files[path]!.ours!)),
    mergeText: start.merge ?? (async (_base, _ours, theirs) => ({ text: theirs, clashes: true })),
    keep: async (stamp, path, data) => { step(`keep ${path} = ${text(data)}`); return `.cache/studio/kept/${stamp}/${path}`; },
    unkeep: async (_stamp, path) => step(`unkeep ${path}`),
    setAside: async (paths) => step(`setAside ${paths.join(" ")}`),
    fastForwardMain: async () => step("fastForwardMain"),
    put: async (path, data) => step(`put ${path} = ${text(data)}`),
  };
  return { git, calls };
}

describe("follow: one file changed on both sides", () => {
  const never: FollowGit["mergeText"] = async () => { throw new Error("not asked"); };
  const merged = (out: string, clashes: boolean): FollowGit["mergeText"] => async () => ({ text: bytes(out), clashes });

  test("the same change on both sides is no clash, whatever the kind of file", async () => {
    expect(await decide("site/data/hours.yml", bytes("a"), bytes("b"), bytes("b"), never)).toEqual({ how: "same", result: bytes("b") });
    expect(await decide("site/photos/bar.jpg", null, bytes("\0x"), bytes("\0x"), never)).toEqual({ how: "same", result: bytes("\0x") });
    expect(await decide("site/events/quiz.md", bytes("a"), null, null, never)).toEqual({ how: "same", result: null });
  });

  test("text is merged: without a clash both changes stand, with one the result is marked", async () => {
    expect(await decide("site/data/hours.yml", bytes("a"), bytes("b"), bytes("c"), merged("bc", false))).toEqual({ how: "both", result: bytes("bc") });
    expect(await decide("site/events/quiz.md", bytes("a"), bytes("b"), bytes("c"), merged("c", true))).toEqual({ how: "lines", result: bytes("c") });
  });

  test("a photo, an add on both sides, a removal on either side and text git cannot merge all end as main has them", async () => {
    expect(await decide("site/photos/bar.jpg", bytes("1"), bytes("2"), bytes("3"), never)).toEqual({ how: "whole", result: bytes("3") });
    expect(await decide("site/data/menu.yml", bytes("a"), bytes("b\0"), bytes("c"), never)).toEqual({ how: "whole", result: bytes("c") });
    expect(await decide("site/events/quiz.md", null, bytes("mine"), bytes("theirs"), never)).toEqual({ how: "whole", result: bytes("theirs") });
    expect(await decide("site/events/quiz.md", bytes("a"), null, bytes("c"), never)).toEqual({ how: "whole", result: bytes("c") });
    expect(await decide("site/events/quiz.md", bytes("a"), bytes("b"), null, never)).toEqual({ how: "whole", result: null });
    expect(await decide("site/data/menu.yml", bytes("a"), bytes("b"), bytes("c"), async () => null)).toEqual({ how: "whole", result: bytes("c") });
    expect(await decide("site/data/menu.yml", bytes("a"), bytes("b"), bytes("c"), never)).toEqual({ how: "whole", result: bytes("c") });
  });
});

describe("follow: the order of the steps, with fakes", () => {
  test("ANTI: on an edit/ branch, or any branch but main, nothing is asked at all", async () => {
    for (const branch of ["edit/2026-12-05-opening-hours-updated", "design-looks"]) {
      const g = fakeGit({ branch });
      expect(await follow({ git: g.git })).toEqual({ state: "away" });
      expect(g.calls).toEqual([]);
    }
  });

  test("ANTI: a fetch that fails (offline) is not an error and nothing else is asked", async () => {
    const g = fakeGit({ offline: true, files: { "site/data/hours.yml": { base: "a", ours: "b", theirs: "c", status: "modified" } } });
    expect(await follow({ git: g.git })).toEqual({ state: "offline" });
    expect(g.calls).toEqual(["fetchMain"]);
  });

  test("main did not move, or this folder holds commits GitHub does not have: nothing moves", async () => {
    const still = fakeGit({ from: "aaaa", to: "aaaa" });
    expect(await follow({ git: still.git })).toEqual({ state: "current" });
    expect(still.calls).toEqual(["fetchMain"]);
    const apart = fakeGit({ ancestor: false });
    expect(await follow({ git: apart.git })).toEqual({ state: "diverged" });
    expect(apart.calls).toEqual(["fetchMain"]);
  });

  test("ANTI: main brings a file outside the content folders: nothing is copied, set aside, moved or written, and the answer is restart", async () => {
    for (const foreign of ["src/studio/server.ts", "package.json", "site/data/tokens.json", "site/templates/layouts/base.liquid", "site/photos/original.HEIC"]) {
      const g = fakeGit({ incoming: ["site/data/hours.yml", foreign], files: { "site/data/hours.yml": { base: "a", ours: "b", theirs: "c", status: "modified" } } });
      expect(await follow({ git: g.git })).toEqual({ state: "restart", from: "aaaa", to: "bbbb" });
      expect(g.calls).toEqual(["fetchMain"]);
    }
  });

  test("docs, tests and workflows run nothing on this Mac: main moves with them, alone or beside content, and no restart is asked", async () => {
    for (const paper of ["docs/architecture.md", "README.md", "CLAUDE.md", "test/site.test.ts", ".github/workflows/deploy.yml", "docs/looks.json"]) {
      const alone = fakeGit({ incoming: [paper], files: {} });
      expect(await follow({ git: alone.git })).toEqual({ state: "moved", from: "aaaa", to: "bbbb", kept: [] });
      expect(alone.calls).toEqual(["fetchMain", "setAside ", "fastForwardMain"]);
      const beside = fakeGit({ incoming: ["site/data/hours.yml", paper], files: { "site/data/hours.yml": { base: "a", ours: "b", theirs: "c", status: "modified" } } });
      expect(await follow({ git: beside.git })).toMatchObject({ state: "moved", kept: [{ path: "site/data/hours.yml", how: "lines" }] });
    }
  });

  test("ANTI: paperwork beside code is still a restart, and so is anything that only looks like paperwork", async () => {
    for (const foreign of ["src/studio/server.ts", "src/studio/CHANGELOG.md", "site/README.md", "docs/../src/render.ts", "Docs/x.md", "app/README.md", "scripts/notes.md", "tools/README.md"]) {
      const g = fakeGit({ incoming: ["docs/architecture.md", foreign], files: {} });
      expect(await follow({ git: g.git })).toEqual({ state: "restart", from: "aaaa", to: "bbbb" });
      expect(g.calls).toEqual(["fetchMain"]);
    }
  });

  test("ANTI: a paperwork file that was also changed in this folder is never merged or overwritten: nothing moves", async () => {
    const g = fakeGit({ incoming: ["docs/architecture.md", "site/data/hours.yml"], files: { "docs/architecture.md": { base: "a", ours: "mine", theirs: "c", status: "modified" }, "site/data/hours.yml": { base: "a", ours: "b", theirs: "c", status: "modified" } } });
    expect(await follow({ git: g.git })).toEqual({ state: "restart", from: "aaaa", to: "bbbb" });
    expect(g.calls).toEqual(["fetchMain"]);
  });

  test("nothing local in the way: main moves and nothing is written by hand", async () => {
    const g = fakeGit({ incoming: ["site/data/hours.yml"], files: { "site/data/menu.yml": { base: "a", ours: "mine", theirs: "a", status: "modified" } } });
    expect(await follow({ git: g.git })).toEqual({ state: "moved", from: "aaaa", to: "bbbb", kept: [] });
    expect(g.calls).toEqual(["fetchMain", "setAside ", "fastForwardMain"]);
  });

  test("every local version is copied before the folder is touched; then set aside, main moves, merged text is written, and copies of files that lost nothing go again", async () => {
    const g = fakeGit({
      files: {
        "site/data/hours.yml": { base: "a", ours: "clash", theirs: "theirs", status: "modified" },
        "site/data/menu.yml": { base: "a", ours: "apart", theirs: "theirs", status: "modified" },
        "site/events/quiz.md": { base: "a", ours: "x", theirs: "x", status: "modified" },
        "site/photos/bar.jpg": { base: "1", ours: "2", theirs: "3", status: "modified" },
        "site/events/gone-here.md": { base: "a", ours: null, theirs: "c", status: "removed" },
        "site/events/gone-there.md": { base: "a", ours: "b", theirs: null, status: "modified" },
      },
      merge: async (_base, ours) => (text(ours) === "apart" ? { text: bytes("apart+theirs"), clashes: false } : { text: bytes("theirs+rest of mine"), clashes: true }),
    });
    const found = await follow({ git: g.git, now: NOW });
    const at = (path: string) => `.cache/studio/kept/20261205-201530/${path}`;
    expect(found).toEqual({ state: "moved", from: "aaaa", to: "bbbb", kept: [
      { path: "site/data/hours.yml", status: "modified", how: "lines", copy: at("site/data/hours.yml") },
      { path: "site/photos/bar.jpg", status: "modified", how: "whole", copy: at("site/photos/bar.jpg") },
      { path: "site/events/gone-here.md", status: "removed", how: "whole", copy: null },
      { path: "site/events/gone-there.md", status: "modified", how: "gone", copy: at("site/events/gone-there.md") },
    ] });
    expect(g.calls).toEqual([
      "fetchMain",
      "keep site/data/hours.yml = clash", "keep site/data/menu.yml = apart", "keep site/events/quiz.md = x", "keep site/photos/bar.jpg = 2", "keep site/events/gone-there.md = b",
      "setAside site/data/hours.yml site/data/menu.yml site/events/quiz.md site/photos/bar.jpg site/events/gone-here.md site/events/gone-there.md",
      "fastForwardMain",
      "put site/data/hours.yml = theirs+rest of mine", "put site/data/menu.yml = apart+theirs",
      "unkeep site/data/menu.yml", "unkeep site/events/quiz.md",
    ]);
  });

  test("a copy that cannot be made stops the follow before the folder is touched", async () => {
    const g = fakeGit({ failAt: "keep", files: { "site/data/hours.yml": { base: "a", ours: "b", theirs: "c", status: "modified" } } });
    expect(await follow({ git: g.git })).toEqual({ state: "failed", detail: "keep went wrong" });
    expect(g.calls).toEqual(["fetchMain", "keep site/data/hours.yml = b"]);
  });

  test("main could not be moved: every local version goes back where it was, a removal included", async () => {
    const g = fakeGit({ failAt: "fastForwardMain", files: {
      "site/data/hours.yml": { base: "a", ours: "mine", theirs: "c", status: "modified" },
      "site/events/quiz.md": { base: "a", ours: null, theirs: "c", status: "removed" },
    } });
    expect(await follow({ git: g.git })).toEqual({ state: "failed", detail: "fastForwardMain went wrong" });
    expect(g.calls.slice(-3)).toEqual(["fastForwardMain", "put site/data/hours.yml = mine", "put site/events/quiz.md = null"]);
  });

  test("ANTI: the follow has no way to stage, commit or push: its git has no such command", () => {
    expect(Object.keys(fakeGit().git).sort()).toEqual(["blobAt", "branch", "fastForwardMain", "fetchMain", "head", "incoming", "isAncestor", "keep", "mainHead", "mergeText", "onDisk", "put", "setAside", "uncommitted", "unkeep"]);
  });
});

describe("follow: the note", () => {
  const hours: KeptFile = { path: "site/data/hours.yml", status: "modified", how: "lines", copy: ".cache/studio/kept/20261205-201530/site/data/hours.yml" };
  const photo: KeptFile = { path: "site/moments/2026-12-01-quiz.jpg", status: "modified", how: "whole", copy: ".cache/studio/kept/20261205-201530/site/moments/2026-12-01-quiz.jpg" };

  test("each file is named as the Studio names changes, with what happened to it and where the local version went", () => {
    const back: KeptFile = { path: "site/events/quiz.md", status: "removed", how: "whole", copy: null };
    const gone: KeptFile = { path: "site/events/beer-pong.md", status: "modified", how: "gone", copy: ".cache/studio/kept/20261205-201530/site/events/beer-pong.md" };
    expect(noteLines({ files: [hours, photo, back, gone] }, STRINGS)).toEqual([
      { what: "Opening hours updated", path: "data/hours.yml", how: STRINGS.follow_how_lines, copy: STRINGS.follow_copy(hours.copy!) },
      { what: "1 photo updated", path: "moments/2026-12-01-quiz.jpg", how: STRINGS.follow_how_whole, copy: STRINGS.follow_copy(photo.copy!) },
      { what: "1 event removed", path: "events/quiz.md", how: STRINGS.follow_how_back, copy: "" },
      { what: "1 event updated", path: "events/beer-pong.md", how: STRINGS.follow_how_gone, copy: STRINGS.follow_copy(gone.copy!) },
    ]);
    expect(STRINGS.follow_title).toContain("other Mac");
    expect(STRINGS.follow_how_lines).toContain("other Mac");
  });

  test("a second follow adds to an open note, and nothing lost leaves it as it was", () => {
    expect(joinNote(null, [])).toBeNull();
    expect(joinNote(null, [hours])).toEqual({ files: [hours] });
    expect(joinNote({ files: [hours] }, [])).toEqual({ files: [hours] });
    const again = { ...hours, how: "whole" as const };
    expect(joinNote({ files: [hours, photo] }, [again])).toEqual({ files: [photo, again] });
  });

  test("a note read from disk is checked: only content files with known words come back", () => {
    expect(readNote(null)).toBeNull();
    expect(readNote({ files: "x" })).toBeNull();
    expect(readNote({ files: [{ ...hours, path: "src/studio/server.ts" }, { ...hours, how: "all" }] })).toBeNull();
    expect(readNote(JSON.parse(JSON.stringify({ files: [hours, { ...photo, path: "../x" }] })))).toEqual({ files: [hours] });
  });

  test("the folder of the copies is named after the time", () => {
    expect(stampOf(NOW)).toBe("20261205-201530");
  });
});

// ---------- real git: a bare repository and two clones ----------

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function sh(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString();
}

const HOURS = ["# Opening hours.", "regular:", "  - days: [mo, tu, we, th]", '    open: "16:00"', '    close: "00:00"', "  - days: [fr, sa]", '    open: "16:00"', '    close: "02:00"', "  - days: [su]", '    open: "10:00"', '    close: "22:00"', "exceptions: []", ""].join("\n");
const JPG = (seed: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, seed, 0, seed, 255, 0, seed]);
const FIRST: Record<string, string | Uint8Array> = {
  ".gitignore": "node_modules/\n.cache/\n",
  "README.md": "Read me\n",
  "src/studio/version.json": '{ "version": "0.12.4" }\n',
  "site/data/hours.yml": HOURS,
  "site/data/menu.yml": "drinks:\n  - slug: negroni\n    name: Negroni\n",
  "site/data/tokens.json": "{}\n",
  "site/events/quiz.md": "---\ntitle: Quiz\n---\nEvery Monday.\n",
  "site/events/beer-pong.md": "---\ntitle: Beer pong\n---\n",
  "site/events/chess.md": "---\ntitle: Chess\n---\n",
  "site/moments/2026-12-01-bar.jpg": JPG(1),
  "site/moments/2026-12-01-bar.md": "---\ncaption:\n  en: The bar\n---\n",
  "site/photos/menu-negroni.jpg": JPG(2),
};

/** "GitHub" (bare), this Mac's folder and the other Mac's folder, all on the same first commit. */
function twoMacs() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "robins-follow-test-")));
  temps.push(dir);
  const [bare, here, there] = [join(dir, "github.git"), join(dir, "here"), join(dir, "there")];
  mkdirSync(there);
  sh(there, "init", "--quiet", "-b", "main");
  for (const [path, data] of Object.entries(FIRST)) write(there, path, data);
  sh(there, "add", "-A");
  sh(there, "commit", "--quiet", "-m", "First version");
  sh(dir, "clone", "--quiet", "--bare", there, bare);
  sh(there, "remote", "add", "origin", bare);
  sh(dir, "clone", "--quiet", bare, here);
  return { bare, here, there, git: studioGit(here, { remote: bare }) };
}
function write(root: string, path: string, data: string | Uint8Array) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), data);
}
const read = (root: string, path: string) => readFileSync(join(root, path));
const readText = (root: string, path: string) => readFileSync(join(root, path), "utf8");
/** The other Mac publishes: its folder as it stands becomes the new main on "GitHub". */
function publishFrom(there: string, bare: string, message = "Published from the other Mac"): string {
  sh(there, "add", "-A");
  sh(there, "commit", "--quiet", "-m", message);
  sh(there, "push", "--quiet", bare, "HEAD:refs/heads/main");
  return sh(there, "rev-parse", "HEAD").trim();
}
/** Every file of the folder outside .git, the cache and the content folders, with its bytes. */
function outsideScope(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of new Bun.Glob("**/*").scanSync({ cwd: root, dot: true })) if (!p.startsWith(".git/") && !p.startsWith(".cache/") && !inEditScope(p)) out[p] = read(root, p).toString("base64");
  return out;
}
const keptFiles = (root: string) => (existsSync(join(root, KEPT_DIR)) ? [...new Bun.Glob("**/*").scanSync({ cwd: join(root, KEPT_DIR) })].sort() : []);

describe("follow: real git, this Mac and the other Mac", () => {
  test("C142: main moved by content only and nothing is unpublished here: the folder is on the new main", async () => {
    const { bare, here, there, git } = twoMacs();
    write(there, "site/data/hours.yml", HOURS.replace('"22:00"', '"23:00"'));
    write(there, "site/events/darts.md", "---\ntitle: Darts\n---\n");
    rmSync(join(there, "site/events/chess.md"));
    write(there, "site/moments/2026-12-01-bar.jpg", JPG(9));
    const to = publishFrom(there, bare);
    const from = sh(here, "rev-parse", "HEAD").trim();
    expect(await follow({ git })).toEqual({ state: "moved", from, to, kept: [] });
    expect(sh(here, "rev-parse", "HEAD").trim()).toBe(to);
    expect(await git.branch()).toBe("main");
    expect(sh(here, "status", "--porcelain")).toBe("");
    expect(readText(here, "site/data/hours.yml")).toContain('"23:00"');
    expect(existsSync(join(here, "site/events/darts.md"))).toBe(true);
    expect(existsSync(join(here, "site/events/chess.md"))).toBe(false);
    expect(read(here, "site/moments/2026-12-01-bar.jpg").equals(Buffer.from(JPG(9)))).toBe(true);
    expect(await follow({ git })).toEqual({ state: "current" });
  });

  test("C143: unpublished changes in files the other Mac did not touch are the same bytes afterwards: edited, removed and new", async () => {
    const { bare, here, there, git } = twoMacs();
    const mine = HOURS.replace('"22:00"', '"21:30"') + "# a note of mine, no newline at the end";
    write(here, "site/data/hours.yml", mine);
    rmSync(join(here, "site/events/chess.md"));
    write(here, "site/events/darts.md", "---\ntitle: Darts\n---\n");
    write(here, "site/moments/2026-12-05-new.jpg", JPG(7));
    write(here, "site/photos/menu-negroni.jpg", JPG(8));
    const before = sh(here, "status", "--porcelain");
    write(there, "site/data/menu.yml", "drinks:\n  - slug: spritz\n    name: Spritz\n");
    write(there, "site/events/quiz.md", "---\ntitle: Quiz\n---\nEvery Tuesday.\n");
    const to = publishFrom(there, bare);
    expect(await follow({ git })).toMatchObject({ state: "moved", to, kept: [] });
    expect(sh(here, "rev-parse", "HEAD").trim()).toBe(to);
    expect(readText(here, "site/data/hours.yml")).toBe(mine);
    expect(existsSync(join(here, "site/events/chess.md"))).toBe(false);
    expect(readText(here, "site/events/darts.md")).toBe("---\ntitle: Darts\n---\n");
    expect(read(here, "site/moments/2026-12-05-new.jpg").equals(Buffer.from(JPG(7)))).toBe(true);
    expect(read(here, "site/photos/menu-negroni.jpg").equals(Buffer.from(JPG(8)))).toBe(true);
    expect(sh(here, "status", "--porcelain")).toBe(before);
    expect((await git.changes()).map((c) => `${c.status} ${c.path}`)).toEqual(["modified site/data/hours.yml", "removed site/events/chess.md", "added site/events/darts.md", "added site/moments/2026-12-05-new.jpg", "modified site/photos/menu-negroni.jpg"]);
    expect(readText(here, "site/events/quiz.md")).toContain("Tuesday");
    expect(keptFiles(here)).toEqual([]);
  });

  test("C144: a text file changed on both sides in different places holds both changes, nothing is reported and no copy is left", async () => {
    const { bare, here, there, git } = twoMacs();
    write(here, "site/data/hours.yml", HOURS.replace('open: "10:00"', 'open: "11:00"'));
    write(there, "site/data/hours.yml", HOURS.replace("[mo, tu, we, th]", "[mo, tu, we]"));
    const to = publishFrom(there, bare);
    expect(await follow({ git })).toMatchObject({ state: "moved", to, kept: [] });
    expect(readText(here, "site/data/hours.yml")).toBe(HOURS.replace('open: "10:00"', 'open: "11:00"').replace("[mo, tu, we, th]", "[mo, tu, we]"));
    // The part that is only here is still an unpublished change.
    expect(await git.changes()).toEqual([{ path: "site/data/hours.yml", status: "modified" }]);
    expect(sh(here, "diff", "HEAD", "--", "site/data/hours.yml")).toContain('+    open: "11:00"');
    expect(keptFiles(here)).toEqual([]);
  });

  test("C145, C147: the same place changed on both sides holds the other Mac's lines, local edits elsewhere stay, and the local version is copied where git and Publish cannot see it", async () => {
    const { bare, here, there, git } = twoMacs();
    const mine = HOURS.replace('close: "22:00"', 'close: "21:00"').replace("[mo, tu, we, th]", "[mo, tu, we]");
    write(here, "site/data/hours.yml", mine);
    write(there, "site/data/hours.yml", HOURS.replace('close: "22:00"', 'close: "23:30"'));
    const to = publishFrom(there, bare);
    const found = await follow({ git, now: NOW });
    const copy = join(KEPT_DIR, "20261205-201530", "site/data/hours.yml");
    expect(found).toMatchObject({ state: "moved", to, kept: [{ path: "site/data/hours.yml", status: "modified", how: "lines", copy }] });
    expect(readText(here, "site/data/hours.yml")).toBe(HOURS.replace('close: "22:00"', 'close: "23:30"').replace("[mo, tu, we, th]", "[mo, tu, we]"));
    expect(readText(here, "site/data/hours.yml")).not.toContain("<<<<<<<");
    // Nothing typed is gone for good: the copy is the local version, byte for byte.
    expect(readText(here, copy)).toBe(mine);
    // git ignores it, so neither the list of changes nor a stage by name from that list can ever hold it.
    expect(sh(here, "check-ignore", copy).trim()).toBe(copy);
    expect(await git.changes()).toEqual([{ path: "site/data/hours.yml", status: "modified" }]);
    expect(sh(here, "status", "--porcelain", "--untracked-files=all")).toBe(" M site/data/hours.yml\n");
    expect(inEditScope(copy)).toBe(false);
  });

  test("C146: a photo changed on both sides, an add on both sides, and a removal against an edit either way end as the other Mac has them and are named; the same change on both sides is not", async () => {
    const { bare, here, there, git } = twoMacs();
    // here                                                   // there
    write(here, "site/moments/2026-12-01-bar.jpg", JPG(5));   write(there, "site/moments/2026-12-01-bar.jpg", JPG(6));
    write(here, "site/events/darts.md", "mine\n");            write(there, "site/events/darts.md", "theirs\n");
    rmSync(join(here, "site/events/quiz.md"));                write(there, "site/events/quiz.md", "---\ntitle: Quiz night\n---\n");
    write(here, "site/events/chess.md", "---\ntitle: Chess club\n---\n"); rmSync(join(there, "site/events/chess.md"));
    write(here, "site/photos/menu-negroni.jpg", JPG(4));      write(there, "site/photos/menu-negroni.jpg", JPG(4));
    write(here, "site/events/karaoke.md", "same\n");          write(there, "site/events/karaoke.md", "same\n");
    rmSync(join(here, "site/events/beer-pong.md"));           rmSync(join(there, "site/events/beer-pong.md"));
    const to = publishFrom(there, bare);
    const found = await follow({ git, now: NOW });
    const at = (path: string) => join(KEPT_DIR, "20261205-201530", path);
    expect(found).toEqual({ state: "moved", from: expect.any(String), to, kept: [
      { path: "site/events/chess.md", status: "modified", how: "gone", copy: at("site/events/chess.md") },
      { path: "site/events/darts.md", status: "added", how: "whole", copy: at("site/events/darts.md") },
      { path: "site/events/quiz.md", status: "removed", how: "whole", copy: null },
      { path: "site/moments/2026-12-01-bar.jpg", status: "modified", how: "whole", copy: at("site/moments/2026-12-01-bar.jpg") },
    ] });
    // The folder is exactly what the other Mac published: nothing is left to publish.
    expect(sh(here, "rev-parse", "HEAD").trim()).toBe(to);
    expect(sh(here, "status", "--porcelain")).toBe("");
    expect(read(here, "site/moments/2026-12-01-bar.jpg").equals(Buffer.from(JPG(6)))).toBe(true);
    expect(readText(here, "site/events/darts.md")).toBe("theirs\n");
    expect(readText(here, "site/events/quiz.md")).toContain("Quiz night");
    expect(existsSync(join(here, "site/events/chess.md"))).toBe(false);
    // The local versions that lost: all there, and only those.
    expect(keptFiles(here)).toEqual(["20261205-201530/site/events/chess.md", "20261205-201530/site/events/darts.md", "20261205-201530/site/moments/2026-12-01-bar.jpg"]);
    expect(read(here, at("site/moments/2026-12-01-bar.jpg")).equals(Buffer.from(JPG(5)))).toBe(true);
    expect(readText(here, at("site/events/darts.md"))).toBe("mine\n");
    expect(readText(here, at("site/events/chess.md"))).toContain("Chess club");
    expect(noteLines({ files: (found as { kept: KeptFile[] }).kept }, STRINGS).map((l) => `${l.what}: ${l.path}`)).toEqual(["1 event updated: events/chess.md", "1 event added: events/darts.md", "1 event removed: events/quiz.md", "1 photo updated: moments/2026-12-01-bar.jpg"]);
  });

  test("C149 ANTI: main brings code along: nothing moves, not even the content in the same commit, and the answer is restart", async () => {
    const { bare, here, there, git } = twoMacs();
    write(here, "site/data/hours.yml", HOURS.replace('"22:00"', '"21:00"'));
    write(there, "site/data/hours.yml", HOURS.replace('"22:00"', '"23:00"'));
    write(there, "src/studio/version.json", '{ "version": "0.12.5" }\n');
    const to = publishFrom(there, bare, "Studio 0.12.5");
    const from = sh(here, "rev-parse", "HEAD").trim();
    const before = sh(here, "status", "--porcelain");
    expect(await follow({ git })).toEqual({ state: "restart", from, to });
    expect(sh(here, "rev-parse", "HEAD").trim()).toBe(from);
    expect(sh(here, "status", "--porcelain")).toBe(before);
    expect(readText(here, "site/data/hours.yml")).toContain('"21:00"');
    expect(readText(here, "src/studio/version.json")).toContain("0.12.4");
    expect(keptFiles(here)).toEqual([]);
    // A design token is not content either, though it lives beside the data files.
    write(there, "site/data/tokens.json", '{ "color": {} }\n');
    publishFrom(there, bare, "Tokens");
    expect(await follow({ git })).toMatchObject({ state: "restart" });
  });

  test("a docs change on main comes in with the content beside it; unpublished work stays and nothing is kept aside", async () => {
    const { bare, here, there, git } = twoMacs();
    write(here, "site/data/hours.yml", HOURS.replace('"22:00"', '"21:00"'));
    write(there, "docs/architecture.md", "# How it works\n");
    write(there, "README.md", "# Read me\n");
    write(there, "site/events/darts.md", "theirs\n");
    const to = publishFrom(there, bare, "Docs and an event");
    const from = sh(here, "rev-parse", "HEAD").trim();
    expect(await follow({ git })).toEqual({ state: "moved", from, to, kept: [] });
    expect(sh(here, "rev-parse", "HEAD").trim()).toBe(to);
    expect(readText(here, "docs/architecture.md")).toBe("# How it works\n");
    expect(readText(here, "site/events/darts.md")).toBe("theirs\n");
    expect(readText(here, "site/data/hours.yml")).toContain('"21:00"');
    expect(sh(here, "status", "--porcelain").trim()).toBe("M site/data/hours.yml");
    expect(keptFiles(here)).toEqual([]);
  });

  test("C149 ANTI: on an edit/ branch the follow leaves everything alone, and does not even fetch", async () => {
    const { bare, here, there, git } = twoMacs();
    sh(here, "switch", "--quiet", "-c", "edit/2026-12-05-opening-hours-updated");
    write(here, "site/data/hours.yml", HOURS.replace('"22:00"', '"21:00"'));
    write(there, "site/data/hours.yml", HOURS.replace('"22:00"', '"23:00"'));
    publishFrom(there, bare);
    const seen = sh(here, "rev-parse", "refs/remotes/origin/main").trim();
    expect(await follow({ git })).toEqual({ state: "away" });
    expect(sh(here, "rev-parse", "refs/remotes/origin/main").trim()).toBe(seen);
    expect(await git.branch()).toBe("edit/2026-12-05-opening-hours-updated");
    expect(readText(here, "site/data/hours.yml")).toContain('"21:00"');
  });

  test("C149 ANTI: offline, the fetch fails: nothing changes and nothing is said", async () => {
    const { here } = twoMacs();
    const git = studioGit(here, { remote: join(here, "..", "no-such-remote.git") });
    write(here, "site/data/hours.yml", HOURS.replace('"22:00"', '"21:00"'));
    const before = [sh(here, "rev-parse", "HEAD"), sh(here, "status", "--porcelain"), readText(here, "site/data/hours.yml")];
    expect(await follow({ git })).toEqual({ state: "offline" });
    expect([sh(here, "rev-parse", "HEAD"), sh(here, "status", "--porcelain"), readText(here, "site/data/hours.yml")]).toEqual(before);
  });

  test("C149 ANTI: a follow with clashes never stages, commits or pushes, leaves the index as HEAD, and touches no file outside the content folders but its copies", async () => {
    const { bare, here, there } = twoMacs();
    const dir = dirname(here);
    const log = join(dir, "git.log");
    const shim = join(dir, "git-shim");
    writeFileSync(shim, `#!/bin/sh\n{ printf 'ARGV'; for a in "$@"; do printf ' %s' "$a"; done; printf '\\n'; } >> "${log}"\nexec git "$@"\n`);
    chmodSync(shim, 0o755);
    const git = studioGit(here, { remote: bare, bin: shim });
    // Unpublished here: a clash in the hours, a staged photo of the same name as one coming in, a hand edit to the code.
    write(here, "site/data/hours.yml", HOURS.replace('close: "22:00"', 'close: "21:00"'));
    write(here, "site/photos/menu-spritz.jpg", JPG(3));
    sh(here, "add", "site/photos/menu-spritz.jpg");
    write(here, "README.md", "Read me, edited by hand\n");
    write(here, "notes.txt", "not content\n");
    write(there, "site/data/hours.yml", HOURS.replace('close: "22:00"', 'close: "23:30"'));
    write(there, "site/photos/menu-spritz.jpg", JPG(33));
    const to = publishFrom(there, bare);
    const outside = outsideScope(here);
    const remoteRefs = sh(bare, "for-each-ref", "--format=%(refname) %(objectname)");
    const found = await follow({ git, now: NOW });
    expect(found).toMatchObject({ state: "moved", to, kept: [{ path: "site/data/hours.yml", how: "lines" }, { path: "site/photos/menu-spritz.jpg", how: "whole", status: "added" }] });
    const commands = readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => l.split(" ")[1]);
    expect(commands.length).toBeGreaterThan(8);
    for (const banned of ["add", "commit", "push", "stash", "reset", "checkout", "switch", "clean"]) expect(commands).not.toContain(banned);
    expect(sh(bare, "for-each-ref", "--format=%(refname) %(objectname)")).toBe(remoteRefs);
    expect(sh(here, "rev-parse", "HEAD").trim()).toBe(to);
    expect(sh(here, "log", "--format=%H", "origin/main..HEAD")).toBe("");
    expect(sh(here, "diff", "--cached", "--name-only")).toBe("");
    expect(outsideScope(here)).toEqual(outside);
    expect(read(here, "site/photos/menu-spritz.jpg").equals(Buffer.from(JPG(33)))).toBe(true);
    expect(read(here, join(KEPT_DIR, "20261205-201530", "site/photos/menu-spritz.jpg")).equals(Buffer.from(JPG(3)))).toBe(true);
    expect([...new Bun.Glob("**/*").scanSync({ cwd: join(here, ".cache"), dot: true })].sort()).toEqual(["studio/kept/20261205-201530/site/data/hours.yml", "studio/kept/20261205-201530/site/photos/menu-spritz.jpg"]);
  });

  test("C149 ANTI: a folder for the copies that git does not ignore stops the follow before anything is touched", async () => {
    const { bare, here, there, git } = twoMacs();
    // This folder forgot to ignore .cache/: a copy there could be picked up by a publish.
    write(here, ".gitignore", "node_modules/\n");
    const mine = HOURS.replace('close: "22:00"', 'close: "21:00"');
    write(here, "site/data/hours.yml", mine);
    write(there, "site/data/hours.yml", HOURS.replace('close: "22:00"', 'close: "23:30"'));
    publishFrom(there, bare);
    const from = sh(here, "rev-parse", "HEAD").trim();
    expect(await follow({ git })).toMatchObject({ state: "failed", detail: expect.stringContaining("not ignored") });
    expect(sh(here, "rev-parse", "HEAD").trim()).toBe(from);
    expect(readText(here, "site/data/hours.yml")).toBe(mine);
    expect(existsSync(join(here, ".cache"))).toBe(false);
  });

  test("C149 ANTI: a crash right after the copies leaves every local edit in the folder and in the copies; the next follow finishes", async () => {
    const { bare, here, there, git } = twoMacs();
    const mine = HOURS.replace('close: "22:00"', 'close: "21:00"');
    write(here, "site/data/hours.yml", mine);
    write(here, "site/events/darts.md", "mine\n");
    write(there, "site/data/hours.yml", HOURS.replace('close: "22:00"', 'close: "23:30"'));
    const to = publishFrom(there, bare);
    // The process dies in the next step, as far as this folder can tell.
    const crashed = await follow({ git: { ...git, setAside: async () => { throw new Error("power cut"); } }, now: NOW });
    expect(crashed).toEqual({ state: "failed", detail: "power cut" });
    expect(readText(here, "site/data/hours.yml")).toBe(mine);
    expect(readText(here, "site/events/darts.md")).toBe("mine\n");
    expect(readText(here, join(KEPT_DIR, "20261205-201530", "site/data/hours.yml"))).toBe(mine);
    // And one that dies after the folder was set aside, before main moved: the edit is in the copy.
    await follow({ git: { ...git, fastForwardMain: async () => { throw new Error("power cut"); }, put: async () => { throw new Error("power cut"); } }, now: new Date(NOW.getTime() + 1000) });
    expect(readText(here, "site/data/hours.yml")).toBe(HOURS);
    expect(readText(here, join(KEPT_DIR, "20261205-201531", "site/data/hours.yml"))).toBe(mine);
    expect(readText(here, "site/events/darts.md")).toBe("mine\n");
    expect(await follow({ git })).toMatchObject({ state: "moved", to, kept: [] });
  });

  test("this folder holds a commit GitHub does not have: left alone", async () => {
    const { bare, here, there, git } = twoMacs();
    write(here, "site/events/darts.md", "mine\n");
    sh(here, "add", "site/events/darts.md");
    sh(here, "commit", "--quiet", "-m", "A commit made by hand");
    write(there, "site/events/quiz.md", "theirs\n");
    publishFrom(there, bare);
    const from = sh(here, "rev-parse", "HEAD").trim();
    expect(await follow({ git })).toEqual({ state: "diverged" });
    expect(sh(here, "rev-parse", "HEAD").trim()).toBe(from);
  });
});
