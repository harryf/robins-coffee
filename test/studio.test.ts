import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, cpSync, statSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GitHubError, type Pull } from "../src/github";
import { inEditScope } from "../src/scope";
import { checkState, studioGitHub } from "../src/studio/checks";
import { branchName, describeChanges, type FileChange } from "../src/studio/describe";
import { authEnv, parseNameStatus, studioGit } from "../src/studio/git";
import { previewFile, refuseApi, safeEditPath, TOKEN_HEADER } from "../src/studio/guard";
import { notesOf, parseHistory } from "../src/studio/history";
import { keychain, validKey, type Keychain, type KeyName } from "../src/studio/keychain";
import { publish, settle, type CheckState, type PublishGit, type PublishGitHub, type Step } from "../src/studio/publish";
import { noteLines } from "../src/studio/follow";
import { FOLLOW_MS, RELOAD_SCRIPT, startStudio, type StudioState } from "../src/studio/server";
import { STRINGS } from "../src/studio/strings";
import { fakeTranslator } from "./fake-translate";

const ROOT = join(import.meta.dir, "..");
import { freezeSite } from "./frozen";
const en = STRINGS;
// Put together at run time, so a search of the folder for it finds only a real leak, never this file.
const DUMMY_TOKEN = ["dummy", "token", "for", "tests", "0123456789"].join("_");

// ---------- helpers: real git in throwaway folders ----------

const temps: string[] = [];
const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "robins-studio-test-")));
  temps.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function sh(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString();
}

/** A working copy on main with a bare "GitHub" next to it. `fill` puts the first files in. */
function repoWithRemote(fill: (root: string) => void): { root: string; bare: string } {
  const dir = temp();
  const root = join(dir, "work");
  const bare = join(dir, "remote.git");
  mkdirSync(root);
  sh(root, "init", "--quiet", "-b", "main");
  writeFileSync(join(root, ".git", "info", "exclude"), "node_modules\n.cache\n");
  sh(root, "config", "user.name", "Test");
  sh(root, "config", "user.email", "test@example.invalid");
  sh(root, "config", "commit.gpgsign", "false");
  fill(root);
  sh(root, "add", "-A");
  sh(root, "commit", "--quiet", "-m", "First version");
  sh(dir, "clone", "--quiet", "--bare", root, bare);
  sh(root, "remote", "add", "origin", bare);
  sh(root, "fetch", "--quiet", "origin");
  return { root, bare };
}

const HOURS_YML = 'regular:\n  - days: [mo, tu, we, th, fr, sa, su]\n    open: "16:00"\n    close: "00:00"\nexceptions: []\n';
const tinyRepo = () => repoWithRemote((root) => {
  mkdirSync(join(root, "site", "data"), { recursive: true });
  mkdirSync(join(root, "site", "events"), { recursive: true });
  writeFileSync(join(root, "site", "data", "hours.yml"), HOURS_YML);
  writeFileSync(join(root, "site", "data", "tokens.json"), "{}\n");
  writeFileSync(join(root, "site", "events", "README.md"), "Events\n");
  writeFileSync(join(root, "README.md"), "Read me\n");
});

/** GitHub played by the bare repository: "merging" moves its main to the pushed commit. */
function fakeGitHub(bare: string | null, over: Partial<PublishGitHub> & { canWrite?: boolean; checks?: CheckState[] } = {}) {
  const calls: string[] = [];
  const pulls: Pull[] = [];
  const checks = [...(over.checks ?? ["passed"])];
  const github: PublishGitHub = {
    async access() {
      calls.push("access");
      return { login: "harryf", canWrite: over.canWrite ?? true };
    },
    async editPulls() {
      calls.push("editPulls");
      return pulls.filter((p) => p.state === "open");
    },
    async pullOf(branch) {
      return pulls.findLast((p) => p.head.ref === branch) ?? null;
    },
    async openPull(branch, base, title) {
      calls.push(`openPull ${branch} -> ${base}: ${title}`);
      const pull = { number: 21 + pulls.length, title, html_url: `https://github.example/pull/${21 + pulls.length}`, state: "open", merged: false, head: { ref: branch, sha: "", repo: { full_name: "x/y" } }, user: { login: "harryf" } };
      pulls.push(pull);
      return pull;
    },
    async check(sha) {
      calls.push(`check ${sha.slice(0, 4)}`);
      return checks.length > 1 ? checks.shift()! : checks[0]!;
    },
    async publish(n, branch, sha) {
      calls.push(`merge #${n} ${branch}`);
      const pull = pulls.find((p) => p.number === n);
      if (pull) Object.assign(pull, { state: "closed", merged: true, head: { ...pull.head, sha } });
      if (bare) {
        sh(bare, "update-ref", "refs/heads/main", sha);
        sh(bare, "update-ref", "-d", `refs/heads/${branch}`);
      }
    },
    ...Object.fromEntries(Object.entries(over).filter(([, v]) => typeof v === "function")),
  };
  return { github, calls, pulls };
}

/** Git as a list of what was asked of it. */
function fakeGit(start: { branch?: string; changes?: FileChange[]; uncommitted?: FileChange[]; taken?: string[]; failAt?: string } = {}) {
  const calls: string[] = [];
  let branch = start.branch ?? "main";
  let committed = false;
  const changes = start.changes ?? [{ path: "site/data/hours.yml", status: "modified" as const }];
  const step = (name: string) => {
    calls.push(name);
    if (start.failAt && name.startsWith(start.failAt)) throw new Error(`${start.failAt} went wrong`);
  };
  const git: PublishGit = {
    branch: async () => branch,
    changes: async () => changes,
    uncommitted: async () => (committed ? [] : start.uncommitted ?? changes),
    branchExists: async (name) => (start.taken ?? []).includes(name),
    createBranch: async (name) => { step(`createBranch ${name}`); branch = name; },
    stage: async (paths) => step(`stage ${paths.join(" ")}`),
    commit: async (message) => { step(`commit ${message}`); committed = true; },
    head: async () => "abcd1234",
    push: async (name) => step(`push ${name}`),
    fetchMain: async () => step("fetchMain"),
    switchTo: async (name) => { step(`switchTo ${name}`); branch = name; },
    fastForwardMain: async () => step("fastForwardMain"),
    deleteBranch: async (name) => step(`deleteBranch ${name}`),
    catchUpMain: async () => step("catchUpMain"),
  };
  return { git, calls, where: () => branch };
}

const NOW = new Date("2026-11-20T21:14:05Z");
const quick = { now: NOW, sleep: async () => {}, pollMs: 1, patienceMs: 5 };

// ---------- strings ----------

describe("studio: its words", () => {
  // Every line said once, a function called with sample values: what the screen can show.
  const said = (t: typeof en) => Object.entries(t).map(([k, v]) => [k, typeof v !== "function" ? v : k === "d_join" ? t.d_join(["x", "y"]) : k === "lang_list" ? t.lang_list(["German", "French"]) : k === "day_short" ? t.day_short("mo") : k === "lang_name" ? t.lang_name("de") : (v as (...a: any[]) => string)(2, "x")] as const);
  test("the Studio speaks English only: one set of words, no German left, no language switch", () => {
    expect(Object.keys(STRINGS).length).toBeGreaterThan(200);
    expect("de" in STRINGS || "en" in STRINGS).toBe(false);
    for (const key of ["language", "in_german", "in_english", "e_both_languages"]) expect(key in STRINGS).toBe(false);
    const all = said(en).map(([, v]) => v).join("\n");
    for (const german of ["Speichern", "Veröffentlichen", "Abbrechen", "Bearbeiten", "Einstellungen"]) expect(all).not.toContain(german);
  });

  test("no line is empty, and none has a long dash or a sharp s", () => {
    for (const [key, text] of said(en)) {
      expect([key, typeof text === "string" && text.trim().length > 0]).toEqual([key, true]);
      expect([key, text.includes(String.fromCharCode(0x2014)) || text.includes("ß")]).toEqual([key, false]);
    }
  });

  test("the languages of the site have names, and a list of them reads as English", () => {
    expect(["de", "fr", "it"].map(en.lang_name)).toEqual(["German", "French", "Italian"]);
    expect(en.lang_list(["German", "French", "Italian"])).toBe("German, French and Italian");
    expect(en.lang_list(["French"])).toBe("French");
    expect(en.translate_missing("French")).toContain("System Settings, then General, then Language & Region, then Translation Languages");
  });

  test("every source file of the Studio is free of the long dash, and no word is typed into the screen's code", async () => {
    const sources = ["src/studio/**/*", "app/*", "scripts/build-app.ts", "test/studio.test.ts"].flatMap((glob) => [...new Bun.Glob(glob).scanSync({ cwd: ROOT })]);
    expect(sources.length).toBeGreaterThan(15);
    for (const p of sources) expect([p, (await Bun.file(join(ROOT, p)).text()).includes(String.fromCharCode(0x2014))]).toEqual([p, false]);
    // A string literal with a space in it, handed to the element builder, would be a word typed into the screen.
    for (const p of ["src/studio/ui/main.ts", "src/studio/ui/sections.ts"]) {
      const code = (await Bun.file(join(ROOT, p)).text()).replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      const typed = [...code.matchAll(/h\("[a-z0-9]+",\s*\{[^{}]*\},\s*"([^"]*[A-Za-z]{3,}[^"]*)"/g)].map((m) => m[1]);
      expect([p, typed]).toEqual([p, []]);
    }
  });
});

// ---------- the describer ----------

describe("studio: what a publish is called", () => {
  const c = (path: string, status: FileChange["status"] = "modified", items?: FileChange["items"]): FileChange => ({ path, status, ...(items ? { items } : {}) });

  test("one kind of change is one plain phrase", () => {
    expect(describeChanges([c("site/data/hours.yml")])).toBe("Opening hours updated");
    expect(describeChanges([c("site/data/menu.yml")])).toBe("Menu updated");
    expect(describeChanges([c("site/data/menu.yml", "added")])).toBe("Menu updated");
    expect(describeChanges([c("site/data/site.yml")])).toBe("Venue details updated");
    expect(describeChanges([c("site/data/i18n.yml")])).toBe("Labels updated");
    expect(describeChanges([c("site/content/en/index.md"), c("site/content/de/index.md")])).toBe("Page texts updated");
    expect(describeChanges([c("site/data/home.yml")])).toBe("Home page updated");
    expect(describeChanges([c("site/data/event-overrides.yml")])).toBe("Event details updated");
  });

  test("changes are combined in a fixed order, with counts", () => {
    const changes = [
      c("site/moments/2026-11-20-negroni.jpg", "added"), c("site/moments/2026-11-20-negroni.md", "added"),
      c("site/events/2026-12-02-beer-pong.md", "added"), c("site/events/2026-12-05-chess.md", "added"),
      c("site/data/hours.yml"),
    ];
    expect(describeChanges(changes)).toBe("Opening hours updated, 2 events added, 1 photo added");
  });

  test("a photo is its picture and its text, counted once; a changed caption is an update", () => {
    expect(describeChanges([c("site/moments/a.jpg", "added"), c("site/moments/a.md", "added"), c("site/moments/b.jpg", "added"), c("site/moments/b.md", "added")])).toBe("2 photos added");
    expect(describeChanges([c("site/moments/a.md")])).toBe("1 photo updated");
    expect(describeChanges([c("site/moments/a.md", "removed"), c("site/moments/a.jpg", "removed")])).toBe("1 photo removed");
  });

  test("events added, changed and removed are told apart", () => {
    expect(describeChanges([c("site/events/a.md", "added"), c("site/events/b.md"), c("site/events/c.md", "removed")])).toBe("1 event added, 1 event updated, 1 event removed");
  });

  test("the albums file says what came and went when the server could count it", () => {
    expect(describeChanges([c("site/data/albums.yml", "modified", { added: 1, removed: 0 })])).toBe("Album added");
    expect(describeChanges([c("site/data/albums.yml", "modified", { added: 2, removed: 0 })])).toBe("2 albums added");
    expect(describeChanges([c("site/data/albums.yml", "modified", { added: 0, removed: 1 })])).toBe("Album removed");
    expect(describeChanges([c("site/data/albums.yml", "modified", { added: 0, removed: 0 })])).toBe("Albums updated");
    expect(describeChanges([c("site/data/albums.yml")])).toBe("Albums updated");
  });

  test("anything else still gets a line", () => {
    expect(describeChanges([c("site/events/README.md")])).toBe("1 other file changed");
    expect(describeChanges([c("site/data/hours.yml"), c("site/data/new.yml", "added"), c("site/data/other.yml")])).toBe("Opening hours updated, 2 other files changed");
    expect(describeChanges([])).toBe("");
  });

  test("the branch is edit/<date>-<slug> of the English line", () => {
    expect(branchName(NOW, "Opening hours updated, 2 events added")).toBe("edit/2026-11-20-opening-hours-updated-2-events-added");
    expect(branchName(NOW, "Menu updated", "211405")).toBe("edit/2026-11-20-menu-updated-211405");
    expect(branchName(NOW, "")).toBe("edit/2026-11-20-change");
  });
});

// ---------- history ----------

describe("studio: history", () => {
  const rec = (sha: string, date: string, who: string, subject: string, body: string, files: string[]) => `\x1e${sha}\x1f${date}\x1f${who}\x1f${subject}\x1f${body}\x1f\n${files.join("\0")}\0`;
  const log = [
    rec("aaa1", "2026-11-20T21:00:00+01:00", "Harry Fuecks", "1 photo added, album added (#21)", '- Photo added: `x.jpg`, "Open mic"\n- Album added: "Comedy"\n\nCo-authored-by: Someone <s@example.org>\n', ["site/moments/x.jpg", "site/moments/x.md", "site/data/albums.yml"]),
    rec("ccc3", "2026-11-19T10:00:00+01:00", "Harry Fuecks", "Studio 0.9.4: tests and the install page (#22)", "", ["src/studio/detail.ts", "site/content/en/studio.md"]),
    rec("ddd4", "2026-11-18T10:00:00+01:00", "Harry Fuecks", "New design tokens", "", ["site/data/tokens.json"]),
    rec("bbb2", "2026-11-16T13:47:54+01:00", "Elias", "Ticker: live music, chess (and more)", "", ["site/data/home.yml"]),
    rec("eee5", "2026-11-15T10:00:00+01:00", "Harry Fuecks", "A merge", "", []),
  ].join("");

  test("git's log becomes rows, newest first, with the lines of the description and the pull request number", () => {
    expect(parseHistory(log)).toEqual([
      { sha: "aaa1", date: "2026-11-20T21:00:00+01:00", who: "Harry Fuecks", what: "1 photo added, album added", pull: 21, notes: ['Photo added: `x.jpg`, "Open mic"', 'Album added: "Comedy"'] },
      { sha: "bbb2", date: "2026-11-16T13:47:54+01:00", who: "Elias", what: "Ticker: live music, chess (and more)", pull: null, notes: [] },
    ]);
    expect(parseHistory("")).toEqual([]);
    // GitHub's squash of several commits starts its body with the title again: said once.
    expect(parseHistory(rec("f", "2026-01-01T00:00:00Z", "A", "Menu updated (#5)", "* Menu updated\n* Price mended", ["site/data/menu.yml"]))[0]!.notes).toEqual(["Price mended"]);
  });

  test("ANTI: work on the code is not a row, even when it carried a text along; nor are design tokens or a commit without files", () => {
    expect(parseHistory(log).map((e) => e.sha)).not.toContain("ccc3");
    expect(parseHistory(log).map((e) => e.sha)).not.toContain("ddd4");
    expect(parseHistory(log).map((e) => e.sha)).not.toContain("eee5");
  });

  test("at most 50 rows, and a long description is cut to twelve lines", () => {
    expect(parseHistory(Array.from({ length: 60 }, (_, i) => rec(`s${i}`, "2026-01-01T00:00:00Z", "A", `Change ${i}`, "", ["site/data/hours.yml"])).join("")).length).toBe(50);
    expect(notesOf(Array.from({ length: 30 }, (_, i) => `* line ${i}`).join("\n"))).toHaveLength(12);
    expect(notesOf("\n- one\n\n  - two\nSigned-off-by: x\n")).toEqual(["one", "two"]);
  });

  test("the real command lists only content changes on origin/main, and says whether the newest is what is live", async () => {
    const { root } = tinyRepo();
    writeFileSync(join(root, "README.md"), "Read me again\n");
    sh(root, "commit", "--quiet", "-am", "Code only");
    writeFileSync(join(root, "site", "data", "hours.yml"), HOURS_YML.replace("16:00", "17:00"));
    sh(root, "commit", "--quiet", "-am", "Opening hours updated (#3)", "-m", "- Opening hours now: mo 17:00 to 00:00");
    sh(root, "push", "--quiet", "origin", "main");
    writeFileSync(join(root, "site", "data", "hours.yml"), HOURS_YML.replace("16:00", "18:00"));
    sh(root, "commit", "--quiet", "-am", "Not on origin yet");
    const git = studioGit(root, { remote: "origin" });
    // The first commit of the folder holds code too, so it is not a row.
    expect(await git.history()).toMatchObject([{ what: "Opening hours updated", who: "Test", pull: 3, notes: ["Opening hours now: mo 17:00 to 00:00"], live: true }]);

    // Work on the code that also changes a content file comes after: the row stays, but it is no longer what is live.
    sh(root, "reset", "--quiet", "--hard", "origin/main");
    writeFileSync(join(root, "README.md"), "Read me a third time\n");
    writeFileSync(join(root, "site", "data", "hours.yml"), HOURS_YML.replace("16:00", "19:00"));
    sh(root, "commit", "--quiet", "-am", "Code and hours together");
    sh(root, "push", "--quiet", "origin", "main");
    expect(await git.history()).toMatchObject([{ what: "Opening hours updated", live: false }]);
  });
});

// ---------- publish: the steps, with fakes ----------

describe("studio: publish steps", () => {
  test("nothing changed: refused before anything is asked of GitHub", async () => {
    const { git, calls } = fakeGit({ changes: [] });
    const gh = fakeGitHub(null);
    expect(await publish({ git, github: gh.github, report: () => {}, ...quick })).toEqual({ ok: false, reason: "nothing" });
    expect(calls).toEqual([]);
    expect(gh.calls).toEqual([]);
  });

  test("a changed file outside the edit scope: refused, nothing staged, committed or pushed", async () => {
    for (const path of ["src/render.ts", "site/data/tokens.json", "site/templates/layouts/base.liquid", ".github/workflows/deploy.yml", "package.json"]) {
      const { git, calls } = fakeGit({ changes: [{ path: "site/data/hours.yml", status: "modified" }, { path, status: "modified" }] });
      const gh = fakeGitHub(null);
      expect(await publish({ git, github: gh.github, report: () => {}, ...quick })).toEqual({ ok: false, reason: "out_of_scope", detail: path });
      expect(calls).toEqual([]);
      expect(gh.calls).toEqual([]);
    }
  });

  test("a branch that is neither main nor an edit branch: refused", async () => {
    const { git, calls } = fakeGit({ branch: "studio-core" });
    expect(await publish({ git, github: fakeGitHub(null).github, report: () => {}, ...quick })).toEqual({ ok: false, reason: "wrong_branch", detail: "studio-core" });
    expect(calls).toEqual([]);
  });

  test("a key that may not write: refused before a branch exists", async () => {
    const { git, calls } = fakeGit();
    expect(await publish({ git, github: fakeGitHub(null, { canWrite: false }).github, report: () => {}, ...quick })).toEqual({ ok: false, reason: "no_write", detail: "harryf" });
    expect(calls).toEqual([]);
  });

  test("anyone who may write: branch, files staged by name, commit, push, pull request, check, merge, back on main", async () => {
    const changes: FileChange[] = [{ path: "site/data/hours.yml", status: "modified" }, { path: "site/events/2026-12-02-beer-pong.md", status: "added" }];
    const { git, calls, where } = fakeGit({ changes });
    const gh = fakeGitHub(null, { checks: ["waiting", "waiting", "passed"] });
    const steps: Step[] = [];
    const result = await publish({ git, github: gh.github, report: (s) => steps.push(s), ...quick, patienceMs: 1000 });
    const branch = "edit/2026-11-20-opening-hours-updated-1-event-added";
    expect(result).toEqual({ ok: true, state: "live", description: "Opening hours updated, 1 event added", pull: { number: 21, url: "https://github.example/pull/21" } });
    expect(calls).toEqual([
      `createBranch ${branch}`,
      "stage site/data/hours.yml site/events/2026-12-02-beer-pong.md",
      "commit Opening hours updated, 1 event added\n\n- `site/data/hours.yml` (modified)\n- `site/events/2026-12-02-beer-pong.md` (added)",
      `push ${branch}`,
      "fetchMain", "switchTo main", "fastForwardMain", `deleteBranch ${branch}`,
    ]);
    expect(gh.calls).toEqual(["access", "editPulls", `openPull ${branch} -> main: Opening hours updated, 1 event added`, "check abcd", "check abcd", "check abcd", `merge #21 ${branch}`]);
    expect(steps).toEqual(["access", "branch", "commit", "push", "pull", "checks", "merge", "sync"]);
    expect(where()).toBe("main");
  });

  test("the commit and the pull request say what changed in plain lines when the Studio can tell", async () => {
    const { git, calls } = fakeGit();
    const bodies: string[] = [];
    const gh = fakeGitHub(null);
    const open = gh.github.openPull;
    gh.github.openPull = (branch, base, title, body) => { bodies.push(body); return open(branch, base, title, body); };
    await publish({ git, github: gh.github, report: () => {}, details: async () => ['Opening hours now: mo 17:00 to 00:00', 'Album added: "Comedy" (`comedy`)'], ...quick });
    expect(calls).toContain('commit Opening hours updated\n\n- Opening hours now: mo 17:00 to 00:00\n- Album added: "Comedy" (`comedy`)');
    expect(bodies).toEqual(['Published from the Studio by @harryf.\n\n- Opening hours now: mo 17:00 to 00:00\n- Album added: "Comedy" (`comedy`)\n']);
    // A describer that breaks never stops a publish: the paths are listed.
    const plain = fakeGit();
    expect(await publish({ git: plain.git, github: fakeGitHub(null).github, report: () => {}, details: async () => { throw new Error("no"); }, ...quick })).toMatchObject({ ok: true });
    expect(plain.calls).toContain("commit Opening hours updated\n\n- `site/data/hours.yml` (modified)");
  });

  test("a key that GitHub knows but refuses (403) is told apart: the words name the two permissions", async () => {
    const { git } = fakeGit();
    const refused = fakeGitHub(null, { openPull: async () => { throw new GitHubError(403, "GitHub said no (403): Resource not accessible by personal access token"); } });
    expect(await publish({ git, github: refused.github, report: () => {}, ...quick })).toEqual({ ok: false, reason: "key_rights", detail: "GitHub said no (403): Resource not accessible by personal access token" });
    expect(STRINGS.fail_key_rights("x")).toMatch(/Contents.*Pull requests.*Read and write/);
  });

  test("nobody waits for the owner: the publish rule never asks who owns the repository", async () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "studio", "publish.ts"), "utf8") + readFileSync(join(import.meta.dir, "..", "src", "github.ts"), "utf8");
    expect(source).not.toMatch(/\.owner\b|permissions\?\.admin/);
  });

  test("GitHub holds the merge back (405): the change is sent and waits, the folder stays on its branch", async () => {
    const held = fakeGitHub(null, { publish: async () => { throw new GitHubError(405, "GitHub said no (405): At least 1 approving review is required"); } });
    const { git, calls, where } = fakeGit();
    const steps: Step[] = [];
    expect(await publish({ git, github: held.github, report: (s) => steps.push(s), ...quick })).toEqual({ ok: true, state: "waiting", description: "Opening hours updated", pull: { number: 21, url: "https://github.example/pull/21" }, detail: "GitHub said no (405): At least 1 approving review is required" });
    expect(steps).toEqual(["access", "branch", "commit", "push", "pull", "checks", "merge"]);
    expect(calls.some((c) => c.startsWith("switchTo") || c.startsWith("fastForward"))).toBe(false);
    expect(where()).toBe("edit/2026-11-20-opening-hours-updated");
  });

  test("ANTI: only an edit/ branch is ever pushed, and only files inside the edit scope are staged", async () => {
    const runs = [
      fakeGit(),
      fakeGit({ changes: [{ path: "site/moments/a.jpg", status: "added" }, { path: "site/moments/a.md", status: "added" }, { path: "site/data/albums.yml", status: "modified" }] }),
      fakeGit({ branch: "edit/2026-11-19-menu-updated", uncommitted: [] }),
      fakeGit({ taken: ["edit/2026-11-20-opening-hours-updated"] }),
    ];
    for (const { git, calls } of runs) {
      await publish({ git, github: fakeGitHub(null).github, report: () => {}, ...quick });
      const pushed = calls.filter((c) => c.startsWith("push ")).map((c) => c.slice(5));
      expect(pushed.length).toBe(1);
      for (const branch of pushed) expect(branch).toMatch(/^edit\/\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/);
      expect(pushed).not.toContain("main");
      expect(pushed).not.toContain("gh-pages");
      for (const staged of calls.filter((c) => c.startsWith("stage ")).flatMap((c) => c.slice(6).split(" "))) expect([staged, inEditScope(staged)]).toEqual([staged, true]);
    }
    // A name that is taken gets the time added; it is still an edit/ branch.
    expect(runs[3]!.calls[0]).toBe("createBranch edit/2026-11-20-opening-hours-updated-211405");
  });

  test("ANTI: a file outside the scope that turns up between the first look and the commit is not staged", async () => {
    const { git, calls, where } = fakeGit({ uncommitted: [{ path: "site/data/hours.yml", status: "modified" }, { path: "src/build.ts", status: "modified" }] });
    const result = await publish({ git, github: fakeGitHub(null).github, report: () => {}, ...quick });
    expect(result).toMatchObject({ ok: false, reason: "git" });
    expect(calls.some((c) => c.startsWith("stage") || c.startsWith("commit") || c.startsWith("push"))).toBe(false);
    expect(where()).toBe("main");
  });

  test("the build check fails: no merge, the pull request is named, the work stays on its branch", async () => {
    const { git, calls, where } = fakeGit();
    const gh = fakeGitHub(null, { checks: ["waiting", "failed"] });
    const result = await publish({ git, github: gh.github, report: () => {}, ...quick, patienceMs: 1000 });
    expect(result).toEqual({ ok: false, reason: "check_failed", pull: { number: 21, url: "https://github.example/pull/21" } });
    expect(gh.calls.some((c) => c.startsWith("merge"))).toBe(false);
    expect(calls.some((c) => c.startsWith("switchTo") || c.startsWith("deleteBranch"))).toBe(false);
    expect(where()).toBe("edit/2026-11-20-opening-hours-updated");
  });

  test("the build check never answers: it gives up after the patience and merges nothing", async () => {
    const gh = fakeGitHub(null, { checks: ["waiting"] });
    const result = await publish({ git: fakeGit().git, github: gh.github, report: () => {}, ...quick });
    expect(result).toMatchObject({ ok: false, reason: "check_timeout", pull: { number: 21 } });
    expect(gh.calls.some((c) => c.startsWith("merge"))).toBe(false);
  });

  test("a failure before the commit puts the working copy back on main with its edits", async () => {
    const { git, calls, where } = fakeGit({ failAt: "commit" });
    const result = await publish({ git, github: fakeGitHub(null).github, report: () => {}, ...quick });
    expect(result).toEqual({ ok: false, reason: "git", detail: "commit went wrong" });
    expect(calls.slice(-2)).toEqual(["switchTo main", "deleteBranch edit/2026-11-20-opening-hours-updated"]);
    expect(calls.some((c) => c.startsWith("push"))).toBe(false);
    expect(where()).toBe("main");
  });

  test("a failed push keeps the commit on its branch; GitHub saying no is told in GitHub's words", async () => {
    const pushFails = fakeGit({ failAt: "push" });
    expect(await publish({ git: pushFails.git, github: fakeGitHub(null).github, report: () => {}, ...quick })).toEqual({ ok: false, reason: "git", detail: "push went wrong" });
    expect(pushFails.calls.some((c) => c.startsWith("deleteBranch") || c.startsWith("switchTo"))).toBe(false);

    const refused = fakeGitHub(null, { publish: async () => { throw new GitHubError(409, "GitHub said no (409): Head branch was modified"); } });
    const { git, where } = fakeGit();
    expect(await publish({ git, github: refused.github, report: () => {}, ...quick })).toEqual({ ok: false, reason: "github", detail: "GitHub said no (409): Head branch was modified", pull: { number: 21, url: "https://github.example/pull/21" } });
    expect(where()).toBe("edit/2026-11-20-opening-hours-updated");
  });

  test("publishing again after a failure carries on: same branch, same pull request, no second one", async () => {
    const branch = "edit/2026-11-20-opening-hours-updated";
    const { git, calls } = fakeGit({ branch, uncommitted: [{ path: "site/data/hours.yml", status: "modified" }] });
    const gh = fakeGitHub(null);
    gh.pulls.push({ number: 7, title: "Opening hours updated", html_url: "https://github.example/pull/7", state: "open", merged: false, head: { ref: branch, sha: "", repo: { full_name: "x/y" } }, user: { login: "harryf" } });
    const result = await publish({ git, github: gh.github, report: () => {}, ...quick });
    expect(result).toMatchObject({ ok: true, state: "live", pull: { number: 7 } });
    expect(calls.some((c) => c.startsWith("createBranch"))).toBe(false);
    expect(gh.calls.some((c) => c.startsWith("openPull"))).toBe(false);
    expect(calls).toContain(`push ${branch}`);
  });

  test("published but this Mac could not be brought back to main: said as a note, not as a failure", async () => {
    const { git } = fakeGit({ failAt: "fastForwardMain" });
    expect(await publish({ git, github: fakeGitHub(null).github, report: () => {}, ...quick })).toMatchObject({ ok: true, state: "live", syncProblem: "fastForwardMain went wrong" });
  });
});

describe("studio: the build check on GitHub", () => {
  test("no run yet or a run in progress waits; the newest run decides", () => {
    expect(checkState([])).toBe("waiting");
    expect(checkState([{ status: "in_progress", conclusion: null }])).toBe("waiting");
    expect(checkState([{ status: "completed", conclusion: "success" }])).toBe("passed");
    expect(checkState([{ status: "completed", conclusion: "failure" }])).toBe("failed");
    expect(checkState([{ status: "completed", conclusion: "failure", started_at: "2026-11-20T10:00:00Z" }, { status: "completed", conclusion: "success", started_at: "2026-11-20T11:00:00Z" }])).toBe("passed");
  });

  test("the call asks api.github.com for the `build` check with the key in the header, never in the address", async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const doFetch = (async (url: string, init?: RequestInit) => {
      seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
      return Response.json({ check_runs: [{ status: "completed", conclusion: "success" }] });
    }) as unknown as typeof fetch;
    expect(await studioGitHub("harryf/robins-coffee", DUMMY_TOKEN, doFetch).check("abc123")).toBe("passed");
    expect(seen).toEqual([{ url: "https://api.github.com/repos/harryf/robins-coffee/commits/abc123/check-runs?check_name=build&per_page=20", auth: `Bearer ${DUMMY_TOKEN}` }]);
  });
});

// ---------- real git ----------

describe("studio: git on a real folder", () => {
  test("name-status output is read, with spaces in names", () => {
    expect(parseNameStatus("M\0site/data/hours.yml\0A\0site/moments/a b.jpg\0D\0site/events/x.md\0")).toEqual([
      { path: "site/data/hours.yml", status: "modified" }, { path: "site/moments/a b.jpg", status: "added" }, { path: "site/events/x.md", status: "removed" },
    ]);
  });

  test("unpublished changes are the difference to origin/main: edited, new and removed files", async () => {
    const { root } = tinyRepo();
    const git = studioGit(root, { remote: "origin" });
    expect(await git.changes()).toEqual([]);
    writeFileSync(join(root, "site", "data", "hours.yml"), HOURS_YML.replace("16:00", "17:00"));
    writeFileSync(join(root, "site", "events", "2026-12-02-beer-pong.md"), "---\ntitle: Beer pong\n---\n");
    rmSync(join(root, "site", "events", "README.md"));
    expect(await git.changes()).toEqual([
      { path: "site/data/hours.yml", status: "modified" },
      { path: "site/events/2026-12-02-beer-pong.md", status: "added" },
      { path: "site/events/README.md", status: "removed" },
    ]);
  });

  test("discard puts one file back to what is live and leaves the others", async () => {
    const { root } = tinyRepo();
    const git = studioGit(root, { remote: "origin" });
    writeFileSync(join(root, "site", "data", "hours.yml"), "broken");
    writeFileSync(join(root, "site", "events", "new.md"), "new");
    rmSync(join(root, "site", "events", "README.md"));
    await git.discard("site/data/hours.yml");
    expect(readFileSync(join(root, "site", "data", "hours.yml"), "utf8")).toBe(HOURS_YML);
    expect((await git.changes()).map((c) => c.path)).toEqual(["site/events/README.md", "site/events/new.md"]);
    await git.discard("site/events/new.md");
    await git.discard("site/events/README.md");
    expect(existsSync(join(root, "site", "events", "new.md"))).toBe(false);
    expect(await git.changes()).toEqual([]);
  });

  test("a whole publish for the owner: the branch reaches the remote, main never moves by a push, and the folder ends on an up to date main", async () => {
    const { root, bare } = tinyRepo();
    const git = studioGit(root, { remote: bare });
    const mainBefore = sh(bare, "rev-parse", "refs/heads/main").trim();
    writeFileSync(join(root, "site", "data", "hours.yml"), HOURS_YML.replace("16:00", "17:00"));
    writeFileSync(join(root, "site", "events", "2026-12-02-beer-pong.md"), "---\ntitle: Beer pong\n---\n");
    let seenOnRemote = "";
    const gh = fakeGitHub(bare, { check: async () => {
      // When the check is asked for, the push has happened: the edit branch is there and main is untouched.
      seenOnRemote = sh(bare, "for-each-ref", "--format=%(refname)").trim();
      expect(sh(bare, "rev-parse", "refs/heads/main").trim()).toBe(mainBefore);
      return "passed";
    } });
    const result = await publish({ git, github: gh.github, report: () => {}, ...quick });
    expect(result).toMatchObject({ ok: true, state: "live", description: "Opening hours updated, 1 event added" });
    expect(seenOnRemote.split("\n")).toEqual(["refs/heads/edit/2026-11-20-opening-hours-updated-1-event-added", "refs/heads/main"]);
    expect(await git.branch()).toBe("main");
    expect(await git.changes()).toEqual([]);
    expect(sh(root, "status", "--porcelain")).toBe("");
    expect(sh(root, "log", "-1", "--format=%s").trim()).toBe("Opening hours updated, 1 event added");
    expect(sh(root, "show", "--name-only", "--format=", "HEAD").trim().split("\n")).toEqual(["site/data/hours.yml", "site/events/2026-12-02-beer-pong.md"]);
    expect(sh(root, "branch", "--format=%(refname:short)").trim()).toBe("main");
    expect(readFileSync(join(root, "site", "data", "hours.yml"), "utf8")).toContain("17:00");
  });

  test("a publish that fails at the check leaves the edits committed on the edit branch, and the next one finishes the job", async () => {
    const { root, bare } = tinyRepo();
    const git = studioGit(root, { remote: bare });
    writeFileSync(join(root, "site", "data", "hours.yml"), HOURS_YML.replace("16:00", "17:00"));
    const gh = fakeGitHub(bare, { checks: ["failed"] });
    expect(await publish({ git, github: gh.github, report: () => {}, ...quick })).toMatchObject({ ok: false, reason: "check_failed" });
    expect(await git.branch()).toBe("edit/2026-11-20-opening-hours-updated");
    expect(readFileSync(join(root, "site", "data", "hours.yml"), "utf8")).toContain("17:00");
    expect((await git.changes()).map((c) => c.path)).toEqual(["site/data/hours.yml"]);

    writeFileSync(join(root, "site", "data", "hours.yml"), HOURS_YML.replace("16:00", "18:00"));
    const second = fakeGitHub(bare);
    second.pulls.push(...gh.pulls);
    expect(await publish({ git, github: second.github, report: () => {}, ...quick })).toMatchObject({ ok: true, state: "live", pull: { number: 21 } });
    expect(second.calls.some((c) => c.startsWith("openPull"))).toBe(false);
    expect(await git.branch()).toBe("main");
    expect(readFileSync(join(root, "site", "data", "hours.yml"), "utf8")).toContain("18:00");
    expect(await git.changes()).toEqual([]);
  });

  // A change that was sent and did not go live in the same run: the check failed here, so the folder stays on its branch.
  const sentAndWaiting = async () => {
    const { root, bare } = tinyRepo();
    const git = studioGit(root, { remote: bare });
    writeFileSync(join(root, "site", "data", "hours.yml"), HOURS_YML.replace("16:00", "17:00"));
    const gh = fakeGitHub(bare, { checks: ["failed"] });
    await publish({ git, github: gh.github, report: () => {}, ...quick });
    const branch = await git.branch();
    const sha = await git.head();
    const pull = { ...gh.pulls[0]!, head: { ...gh.pulls[0]!.head, sha } };
    /** Someone merges it on GitHub: a squash, so main gets a new commit with the same files. */
    const mergeOnGitHub = () => {
      const squash = sh(bare, "commit-tree", `${sha}^{tree}`, "-p", "refs/heads/main", "-m", "Opening hours updated (#21)").trim();
      sh(bare, "update-ref", "refs/heads/main", squash);
      sh(bare, "update-ref", "-d", `refs/heads/${branch}`);
      Object.assign(pull, { state: "closed", merged_at: "2026-11-20T21:30:00Z" });
    };
    return { root, bare, git, branch, pull, mergeOnGitHub, github: { pullOf: async () => pull as Pull | null } };
  };

  test("a sent change that waits: settle says so and moves nothing", async () => {
    const { git, branch, github } = await sentAndWaiting();
    expect(await settle({ git, github })).toEqual({ state: "open", pull: { number: 21, url: "https://github.example/pull/21" }, title: "Opening hours updated" });
    expect(await git.branch()).toBe(branch);
    expect(await settle({ git, github: { pullOf: async () => null } })).toEqual({ state: "none" });
  });

  test("a sent change that someone merged on GitHub: the folder comes back to an up to date main and the branch goes", async () => {
    const { root, bare, git, github, mergeOnGitHub } = await sentAndWaiting();
    mergeOnGitHub();
    expect(await settle({ git, github })).toMatchObject({ state: "landed", pull: { number: 21 } });
    expect(await git.branch()).toBe("main");
    expect(sh(root, "rev-parse", "HEAD")).toBe(sh(bare, "rev-parse", "refs/heads/main"));
    expect(sh(root, "branch", "--format=%(refname:short)").trim()).toBe("main");
    expect(await git.changes()).toEqual([]);
    expect(readFileSync(join(root, "site", "data", "hours.yml"), "utf8")).toContain("17:00");
    expect(await settle({ git, github })).toEqual({ state: "home" });
  });

  test("edits made while it waited come along when it is merged, also in the file that was sent", async () => {
    const { root, git, github, mergeOnGitHub } = await sentAndWaiting();
    writeFileSync(join(root, "site", "data", "hours.yml"), HOURS_YML.replace("16:00", "18:00"));
    writeFileSync(join(root, "site", "events", "new.md"), "---\ntitle: New\n---\n");
    mergeOnGitHub();
    expect(await settle({ git, github })).toMatchObject({ state: "landed" });
    expect(await git.branch()).toBe("main");
    expect(readFileSync(join(root, "site", "data", "hours.yml"), "utf8")).toContain("18:00");
    expect((await git.changes()).map((c) => c.path)).toEqual(["site/data/hours.yml", "site/events/new.md"]);
  });

  test("ANTI: a commit made here after the pull request is never thrown away, and a closed one moves nothing", async () => {
    const { root, git, branch, pull, github, mergeOnGitHub } = await sentAndWaiting();
    Object.assign(pull, { state: "closed" });
    expect(await settle({ git, github })).toMatchObject({ state: "closed", pull: { number: 21 } });
    expect(await git.branch()).toBe(branch);
    writeFileSync(join(root, "site", "data", "hours.yml"), HOURS_YML.replace("16:00", "19:00"));
    sh(root, "commit", "-qam", "one more, not sent");
    mergeOnGitHub();
    expect(await settle({ git, github })).toEqual({ state: "none" });
    expect(await git.branch()).toBe(branch);
    expect(sh(root, "log", "-1", "--format=%s").trim()).toBe("one more, not sent");
  });

  test("the real push refuses main and gh-pages by itself", async () => {
    const { root, bare } = tinyRepo();
    const git = studioGit(root, { remote: bare });
    for (const name of ["main", "gh-pages", "edit", "feature/x"]) expect(git.push(name)).rejects.toThrow("refusing to push");
  });

  test("the key reaches git through its environment only: never in a command line, never in an address", async () => {
    const { root, bare } = tinyRepo();
    const dir = temp();
    const log = join(dir, "git.log");
    const shim = join(dir, "git-shim");
    writeFileSync(shim, `#!/bin/sh\n{ printf 'ARGV'; for a in "$@"; do printf ' %s' "$a"; done; printf '\\n'; env | grep '^GIT_CONFIG' || true; printf 'END\\n'; } >> "${log}"\nexec git "$@"\n`);
    chmodSync(shim, 0o755);
    const git = studioGit(root, { remote: bare, bin: shim, token: async () => DUMMY_TOKEN });
    writeFileSync(join(root, "site", "data", "hours.yml"), HOURS_YML.replace("16:00", "17:00"));
    expect(await publish({ git, github: fakeGitHub(bare).github, report: () => {}, ...quick })).toMatchObject({ ok: true });

    const encoded = btoa(`x-access-token:${DUMMY_TOKEN}`);
    const records = readFileSync(log, "utf8").split("END\n").filter(Boolean).map((r) => ({ argv: r.split("\n").filter((l) => l && !l.startsWith("GIT_CONFIG")).join("\n"), env: r.split("\n").filter((l) => l.startsWith("GIT_CONFIG")).join("\n") }));
    expect(records.length).toBeGreaterThan(8);
    for (const r of records) {
      expect(r.argv).not.toContain(DUMMY_TOKEN);
      expect(r.argv).not.toContain(encoded);
      expect(r.argv).not.toContain("@");
    }
    const talksToRemote = (argv: string) => /^ARGV (push|fetch|ls-remote) /.test(argv);
    const remote = records.filter((r) => talksToRemote(r.argv));
    expect(remote.map((r) => r.argv.split(" ")[1])).toEqual(["ls-remote", "push", "fetch"]);
    for (const r of remote) expect(r.env).toContain(`GIT_CONFIG_VALUE_0=Authorization: Basic ${encoded}`);
    for (const r of records.filter((x) => !talksToRemote(x.argv))) expect(r.env).toBe("");
    expect(remote.find((r) => r.argv.startsWith("ARGV push"))!.argv).toBe(`ARGV push --quiet ${bare} refs/heads/edit/2026-11-20-opening-hours-updated:refs/heads/edit/2026-11-20-opening-hours-updated`);
    // And the header is only ever offered to github.com.
    expect(authEnv(DUMMY_TOKEN).GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraHeader");
    expect(authEnv(null)).toEqual({ GIT_TERMINAL_PROMPT: "0" });
  });
});

// ---------- who may call, what may be written ----------

describe("studio: the guard", () => {
  const self = { port: 4750, token: "t".repeat(72) };
  const req = (headers: Record<string, string>, method = "PUT") => new Request("http://127.0.0.1:4750/_studio/api/file", { method, headers });

  test("the server's own Host, the server's own Origin if any, and this run's token", () => {
    expect(refuseApi(req({ host: "127.0.0.1:4750", origin: "http://127.0.0.1:4750", [TOKEN_HEADER]: self.token }), self)).toBe(null);
    expect(refuseApi(req({ host: "127.0.0.1:4750", [TOKEN_HEADER]: self.token }), self)).toBe(null);
    expect(refuseApi(req({ host: "127.0.0.1:4750", origin: "https://evil.example", [TOKEN_HEADER]: self.token }), self)).toBe("origin");
    expect(refuseApi(req({ host: "127.0.0.1:4750", origin: "http://localhost:4750", [TOKEN_HEADER]: self.token }), self)).toBe("origin");
    expect(refuseApi(req({ host: "127.0.0.1:4750", origin: "null", [TOKEN_HEADER]: self.token }), self)).toBe("origin");
    expect(refuseApi(req({ host: "evil.example:4750", [TOKEN_HEADER]: self.token }), self)).toBe("host");
    expect(refuseApi(req({ host: "localhost:4750", [TOKEN_HEADER]: self.token }), self)).toBe("host");
    expect(refuseApi(req({ host: "127.0.0.1:4750", origin: "http://127.0.0.1:4750" }), self)).toBe("token");
    expect(refuseApi(req({ host: "127.0.0.1:4750", [TOKEN_HEADER]: "x".repeat(72) }), self)).toBe("token");
    expect(refuseApi(req({ host: "127.0.0.1:4750", [TOKEN_HEADER]: self.token }, "GET"), self)).toBe(null);
  });

  test("a write path must be inside the edit scope and written plainly", () => {
    for (const ok of ["site/data/hours.yml", "site/moments/2026-11-20-negroni.jpg", "site/events/2026-12-02-beer-pong.md", "site/content/en/index.md", "site/data/menu.yml"]) expect(safeEditPath(ok)).toBe(ok);
    for (const bad of ["site/data/tokens.json", "package.json", "src/build.ts", "site/templates/layouts/base.liquid", ".git/config", "site/data/../../package.json", "site/content/../../.env", "site/moments/../templates/x.liquid", "/etc/hosts", "site/data//hours.yml", "site/data/./hours.yml", "site\\data\\hours.yml", "site/data/hours.yml\0.jpg", "", null, 7, "site/data/sub/hours.yml"]) expect([bad, safeEditPath(bad)]).toEqual([bad, null]);
  });

  test("a preview address never leaves the preview folder", () => {
    expect(previewFile("/")).toBe("index.html");
    expect(previewFile("/de/")).toBe("de/index.html");
    expect(previewFile("/assets/site.css")).toBe("assets/site.css");
    for (const bad of ["/../package.json", "/%2e%2e/%2e%2e/etc/hosts", "/a/..%2f..%2fb", "/%00", "/%zz"]) expect([bad, previewFile(bad)]).toEqual([bad, null]);
  });
});

// ---------- keychain ----------

describe("studio: keys", () => {
  test("a key is one line without spaces", () => {
    expect(validKey("example-key-with_40.printable-characters")).toBe(true);
    for (const bad of ["", "short", "two words here", "line\nbreak12345", "tab\there12345", 'quote"inside12345', "back\\slash12345", "semi;colon12345", "dollar$(x)12345"]) expect(validKey(bad)).toBe(false);
  });

  test.skipIf(process.platform !== "darwin")("the macOS Keychain keeps a dummy key under a test service, says only that it is there, and forgets it again", async () => {
    const keys = keychain("robins-studio-test-dummy");
    const dummy = "dummy-not-a-real-key-0123456789";
    await keys.remove("github");
    try {
      expect(await keys.has("github")).toBe(false);
      expect(await keys.read("github")).toBe(null);
      await keys.save("github", dummy);
      expect(await keys.has("github")).toBe(true);
      expect(await keys.read("github")).toBe(dummy);
      expect(await keys.has("eventfrog")).toBe(false);
      await keys.save("github", dummy + "-2");
      expect(await keys.read("github")).toBe(dummy + "-2");
    } finally {
      await keys.remove("github");
    }
    expect(await keys.has("github")).toBe(false);
  });
});

// ---------- the server, for real, on a copy of this site ----------

describe("studio: the server", () => {
  const FEED = join(ROOT, "test", "fixtures", "iyf-events.json");
  const stored = new Map<string, string>();
  const keys: Keychain = {
    has: async (name) => stored.has(name),
    read: async (name) => stored.get(name) ?? null,
    save: async (name, value) => void stored.set(name, value),
    remove: async (name) => void stored.delete(name),
  };
  const opened: string[] = [];
  let studio: Awaited<ReturnType<typeof startStudio>>;
  let root = "";
  let bare = "";
  let at = "";
  let gh = fakeGitHub(null);

  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${at}/_studio/api/${path}`, { method, headers: { [TOKEN_HEADER]: studio.token, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const state = async () => (await (await call("GET", "state")).json()) as StudioState;
  const hoursFile = () => readFileSync(join(root, "site", "data", "hours.yml"), "utf8");
  /** Opens the event stream and resolves when the named event arrives. */
  function nextEvent(name: string, ms = 30_000): Promise<boolean> {
    const stop = new AbortController();
    return (async () => {
      const res = await fetch(`${at}/_studio/events`, { signal: stop.signal });
      const reader = res.body!.getReader();
      const timer = setTimeout(() => stop.abort(), ms);
      let text = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return false;
          text += new TextDecoder().decode(value);
          if (text.includes(`event: ${name}\n`)) return true;
        }
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
        stop.abort();
      }
    })();
  }

  /** The preview, asked the way a browser asks it: under the localhost name. */
  const pv = (path: string) => fetch(`${at}${path}`, { headers: { Host: `localhost:${studio.port}` } });

  beforeAll(async () => {
    // A copy of the site as it is in this folder, as its own repository with its own "GitHub".
    ({ root, bare } = repoWithRemote((to) => {
      const list = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: ROOT }).stdout.toString().split("\0").filter(Boolean);
      for (const p of list) {
        // A nested working folder of git shows up here as a directory, not a file: it is not part of the site.
        if (!existsSync(join(ROOT, p)) || statSync(join(ROOT, p)).isDirectory()) continue;
        mkdirSync(dirname(join(to, p)), { recursive: true });
        cpSync(join(ROOT, p), join(to, p));
      }
      freezeSite(join(to, "site"));
      symlinkSync(join(ROOT, "node_modules"), join(to, "node_modules"));
      mkdirSync(join(ROOT, ".cache", "photos"), { recursive: true });
      mkdirSync(join(to, ".cache"));
      symlinkSync(join(ROOT, ".cache", "photos"), join(to, ".cache", "photos"));
      // As the launcher leaves it after an update to this version.
      mkdirSync(join(to, ".cache", "studio"));
      writeFileSync(join(to, ".cache", "studio", "update.json"), JSON.stringify({ result: "updated", from: "1".repeat(40), to: "2".repeat(40), fromVersion: "0.10.1", toVersion: "0.11.0", at: "2026-11-21T08:00:00.000Z" }));
    }));
    gh = fakeGitHub(bare);
    studio = await startStudio({ root, port: 0, events: FEED, remote: bare, keys, github: () => gh.github, open: (url) => void opened.push(url), translate: fakeTranslator() });
    at = `http://127.0.0.1:${studio.port}`;
    await studio.firstBuild;
    await studio.settled();
  }, 120_000);

  afterAll(async () => {
    await studio?.stop();
  });

  test("after an update: the note says the numbers once, Settings has the install day and the changelog at the exact commit", async () => {
    const v = (await state()).version;
    const head = sh(root, "rev-parse", "HEAD").trim();
    const number = JSON.parse(readFileSync(join(ROOT, "src", "studio", "version.json"), "utf8")).version as string;
    expect(v.notice).toEqual({ to: "2".repeat(40), fromVersion: "0.10.1", toVersion: "0.11.0", appRebuilt: undefined });
    expect(v.changelog).toBe(`https://github.com/harryf/robins-coffee/blob/${head}/src/studio/CHANGELOG.md#${number.replace(/\./g, "")}`);
    // The first record of a version is dated by the update that brought it.
    expect(v.installed).toBe("2026-11-21T08:00:00.000Z");
    expect(JSON.parse(readFileSync(join(root, ".cache", "studio", "installed.json"), "utf8"))).toEqual({ version: number, commit: head, at: "2026-11-21T08:00:00.000Z" });
    expect((await call("POST", "notice")).status).toBe(200);
    expect((await state()).version.notice).toBeNull();
    expect(JSON.parse(readFileSync(join(root, ".cache", "studio", "notice.json"), "utf8"))).toEqual({ seen: "2".repeat(40) });
  });

  test("one server: the editing screen under /_studio/ and the preview at /", async () => {
    const screen = await fetch(`${at}/_studio/`);
    expect(screen.status).toBe(200);
    const html = await screen.text();
    expect(html).toContain(`<meta name="studio-token" content="${studio.token}">`);
    const home = await pv(`/`);
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("ROBIN");
    expect((await pv(`/de/`)).status).toBe(200);
    expect((await pv(`/assets/site.css`)).headers.get("content-type")).toContain("text/css");
    const missing = await pv(`/no-such-page/`);
    expect(missing.status).toBe(404);
    expect((await fetch(`${at}/_studio/app.js`)).status).toBe(200);
  });

  test("the editing screen is its own app: no site header, footer or stylesheet, and its colours come from tokens.json", async () => {
    const html = await (await fetch(`${at}/_studio/`)).text();
    expect(html).not.toContain("site.css");
    expect(html).not.toMatch(/<header|<footer|site-header|site-footer/);
    const css = await (await fetch(`${at}/_studio/app.css`)).text();
    const tokens = JSON.parse(readFileSync(join(root, "site", "data", "tokens.json"), "utf8"));
    expect(css).toContain(`--c-bg: ${tokens.color.night.bg};`);
    expect(css).toContain(`@media (max-width: ${tokens.breakpoint.xl})`);
    expect(css).not.toMatch(/breakpoint\(/);
    // The Studio's own stylesheet types no colour and no font size.
    const own = readFileSync(join(ROOT, "src", "studio", "ui", "studio.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(own.match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/gi)).toBe(null);
    expect([...own.matchAll(/font-size:\s*([^;]+)/g)].map((m) => m[1]!).filter((v) => !/^(var\(--size-[a-z]+\)|100%)$/.test(v))).toEqual([]);
    expect((await fetch(`${at}/_studio/fonts/dm-sans.woff2`)).status).toBe(200);
  });

  test("the reload script is added to served pages only, never to a built file, and carries no token", async () => {
    const served = await (await pv(`/`)).text();
    expect(served).toContain(RELOAD_SCRIPT);
    expect(served).not.toContain(studio.token);
    expect((await (await pv(`/no-such-page/`)).text())).toContain(RELOAD_SCRIPT);
    for (const p of new Bun.Glob("**/*.html").scanSync({ cwd: join(root, ".cache", "studio", "preview") })) expect([p, readFileSync(join(root, ".cache", "studio", "preview", p), "utf8").includes("/_studio/events")]).toEqual([p, false]);
    expect(await (await pv(`/assets/js/site.js`)).text()).not.toContain("/_studio/");
  });

  test("ANTI: it listens on 127.0.0.1 only", async () => {
    const outside = Object.values(networkInterfaces()).flat().find((n) => n && n.family === "IPv4" && !n.internal)?.address;
    if (!outside) return;
    const reached = await fetch(`http://${outside}:${studio.port}/`, { signal: AbortSignal.timeout(1500) }).then(() => true, () => false);
    expect(reached).toBe(false);
  });

  test("ANTI: a write with a foreign Origin, a foreign Host, the preview's name or no token gets 403 and changes nothing", async () => {
    const before = hoursFile();
    const body = { path: "site/data/hours.yml", text: "hacked: true\n" };
    const tries: [string, Record<string, string>][] = [
      ["foreign origin", { Origin: "https://evil.example" }],
      ["the preview's origin", { Origin: `http://localhost:${studio.port}` }],
      ["opaque origin", { Origin: "null" }],
      ["no token", { [TOKEN_HEADER]: "" }],
      ["wrong token", { [TOKEN_HEADER]: "0".repeat(studio.token.length) }],
      ["foreign host", { Host: "evil.example" }],
      ["the preview's host", { Host: `localhost:${studio.port}` }],
    ];
    for (const [name, headers] of tries) {
      for (const [method, path, payload] of [["PUT", "file", body], ["PUT", "hours", { week: {} }], ["POST", "discard", { path: body.path }], ["POST", "publish", undefined], ["PUT", "keys/github", { value: DUMMY_TOKEN }], ["POST", "open", { path: "/" }], ["POST", "notice", undefined], ["GET", "state", undefined]] as const) {
        const res = await call(method, path, payload, headers);
        expect([name, method, path, res.status]).toEqual([name, method, path, 403]);
      }
    }
    expect(hoursFile()).toBe(before);
    expect(stored.size).toBe(0);
    expect(opened).toEqual([]);
    // The screen itself is not handed out under the preview's name either, so a preview page cannot read the token.
    expect((await fetch(`${at}/_studio/`, { headers: { Host: `localhost:${studio.port}` } })).status).toBe(403);
    expect((await fetch(`${at}/`, { headers: { Host: `localhost:${studio.port}` } })).status).toBe(200);
    expect((await fetch(`${at}/`, { headers: { Host: "evil.example" } })).status).toBe(403);
    // ANTI: the built site is never served under the screen's own name, where its scripts could read the token.
    for (const path of ["/", "/index.html", "/de/", "/_studiox", "/no-such-page/"]) expect([path, (await fetch(`${at}${path}`)).status]).toEqual([path, 403]);
  });

  test("ANTI: a write outside the edit scope or with a climbing path is refused", async () => {
    for (const path of ["package.json", "src/build.ts", "site/data/tokens.json", "site/templates/layouts/base.liquid", "site/data/../../package.json", "site/content/../../outside.txt", "/tmp/outside.txt", ".git/hooks/pre-commit"]) {
      const res = await call("PUT", "file", { path, text: "nope\n" });
      expect([path, res.status]).toEqual([path, 403]);
      expect([path, (await call("GET", `file?path=${encodeURIComponent(path)}`)).status]).toEqual([path, 403]);
      expect([path, (await call("POST", "discard", { path })).status]).toEqual([path, 403]);
    }
    expect(sh(root, "status", "--porcelain")).toBe("");
    expect(existsSync(join(dirname(root), "outside.txt"))).toBe(false);
  });

  test("a saved change to the hours rewrites hours.yml by the form's rules, rebuilds the preview and tells open tabs to reload", async () => {
    const hours = await (await call("GET", "hours")).json();
    expect(hours.editable).toBe(true);
    expect(await (await pv(`/`)).text()).not.toContain("11:35");
    const reload = nextEvent("reload");
    await Bun.sleep(100);
    const res = await call("PUT", "hours", { week: { ...hours.week, su: { closed: false, open: "11:35", close: "22:00" } } });
    expect(res.status).toBe(200);
    expect(hoursFile()).toContain('open: "11:35"');
    expect(hoursFile().startsWith("# Opening hours.")).toBe(true);
    expect(await reload).toBe(true);
    await studio.settled();
    expect(await (await pv(`/`)).text()).toContain("11:35");
    const now = await state();
    expect(now.build.status).toBe("ok");
    expect(now.changes).toEqual([{ path: "site/data/hours.yml", status: "modified", publishable: true, sent: false }]);
  }, 60_000);

  test("hours the form's rules refuse are not written, and the reason is said in English", async () => {
    const before = hoursFile();
    const hours = await (await call("GET", "hours")).json();
    const bad = { ...hours.week, tu: { closed: false, open: "16:00", close: "16:00" } };
    const res = await call("PUT", "hours", { week: bad, lang: "de" });
    expect(res.status).toBe(422);
    expect((await res.json()).problems).toEqual(["tu: opening and closing time are the same"]);
    expect((await (await call("PUT", "hours", { week: bad })).json()).problems).toEqual(["tu: opening and closing time are the same"]);
    expect((await call("PUT", "hours", { week: { mo: {} } })).status).toBe(400);
    expect(hoursFile()).toBe(before);
  });

  test.skipIf(process.platform !== "darwin")("a change made by hand on disk rebuilds and reloads too", async () => {
    const reload = nextEvent("reload");
    await Bun.sleep(100);
    writeFileSync(join(root, "site", "data", "hours.yml"), hoursFile().replace("11:35", "11:40"));
    expect(await reload).toBe(true);
    await studio.settled();
    expect(await (await pv(`/`)).text()).toContain("11:40");
  }, 60_000);

  test("a build that fails is reported and the last good preview stays; discarding the file mends it", async () => {
    const good = await (await pv(`/`)).text();
    const failed = nextEvent("state");
    expect((await call("PUT", "file", { path: "site/data/home.yml", text: "sections: [no-such-section\n" })).status).toBe(200);
    await failed;
    await studio.settled();
    const broken = await state();
    expect(broken.build.status).toBe("failed");
    // What went wrong and where, without the stack of the program that noticed.
    expect(broken.build.log).toContain("YAMLParseError");
    expect(broken.build.log).toContain("sections: [no-such-section");
    expect(broken.build.log).not.toMatch(/node_modules|^\s*at /m);
    const still = await pv(`/`);
    expect(still.status).toBe(200);
    expect(await still.text()).toBe(good);
    // And what does not build is not published.
    stored.set("github", DUMMY_TOKEN);
    expect((await call("POST", "publish")).status).toBe(409);
    expect((await state()).publish.result).toEqual({ ok: false, reason: "build" });
    stored.clear();
    expect(gh.calls).toEqual([]);

    expect((await call("POST", "discard", { path: "site/data/home.yml" })).status).toBe(200);
    await studio.settled();
    const mended = await state();
    expect(mended.build.status).toBe("ok");
    expect(mended.changes.map((c) => c.path)).toEqual(["site/data/hours.yml"]);
  }, 60_000);

  test("a changed file outside the content folders is listed as not publishable", async () => {
    writeFileSync(join(root, "README.md"), readFileSync(join(root, "README.md"), "utf8") + "\nlocal note\n");
    const now = await state();
    expect(now.changes.find((c) => c.path === "README.md")).toEqual({ path: "README.md", status: "modified", publishable: false, sent: false });
    await call("POST", "publish");
    expect(await studio.published()).toEqual({ ok: false, reason: "no_key" });
    stored.set("github", DUMMY_TOKEN);
    await call("POST", "publish");
    expect(await studio.published()).toEqual({ ok: false, reason: "out_of_scope", detail: "README.md" });
    stored.clear();
    sh(root, "checkout", "--", "README.md");
    expect(gh.calls).toEqual([]);
  });

  test("keys: the screen learns only saved or not saved, and no answer ever holds the value", async () => {
    expect((await state()).keys).toEqual({ github: false, eventfrog: false });
    const saved = await call("PUT", "keys/github", { value: `  ${DUMMY_TOKEN}\n` });
    expect(saved.status).toBe(200);
    const answer = await saved.text();
    expect(JSON.parse(answer)).toEqual({ ok: true, saved: true });
    expect(stored.get("github")).toBe(DUMMY_TOKEN);
    const all = JSON.stringify(await state());
    expect(JSON.parse(all).keys).toEqual({ github: true, eventfrog: false });
    for (const text of [answer, all, await (await fetch(`${at}/_studio/`)).text(), await (await call("GET", "history")).text()]) expect(text).not.toContain(DUMMY_TOKEN);
    expect((await call("GET", "keys/github")).status).toBe(404);
    expect((await call("GET", "keys")).status).toBe(404);
    expect((await call("PUT", "keys/github", { value: "two words" })).status).toBe(422);
    expect((await call("PUT", "keys/other", { value: DUMMY_TOKEN })).status).toBe(404);
    expect((await (await call("PUT", "keys/eventfrog", { value: "dummy-eventfrog-key-123" })).json()).saved).toBe(true);
    expect((await (await call("DELETE", "keys/eventfrog")).json()).saved).toBe(false);
    // Nothing of it in the working copy either.
    expect(Bun.spawnSync(["grep", "-rIl", "--exclude-dir=node_modules", "--exclude-dir=.git", DUMMY_TOKEN, root]).stdout.toString()).toBe("");
  });

  test("the preview button opens the preview's own address and nothing else", async () => {
    expect((await call("POST", "open", { path: "/" })).status).toBe(200);
    expect((await call("POST", "open", { path: "/de/" })).status).toBe(200);
    expect(opened).toEqual([`http://localhost:${studio.port}/`, `http://localhost:${studio.port}/de/`]);
    for (const path of ["//evil.example/", "https://evil.example/", "\\\\evil"]) expect((await call("POST", "open", { path })).status).toBe(400);
    expect(opened.length).toBe(2);
  });

  test("history comes from git, newest first", async () => {
    const { entries } = await (await call("GET", "history")).json();
    // The folder's one commit holds the code too, so it is not a content change.
    expect(entries).toEqual([]);
  });

  test("ANTI: the raw file route takes text for text files only; bytes and pictures have no way in through it", async () => {
    const before = (await state()).changes.map((c) => c.path);
    expect((await call("PUT", "file", { path: "site/moments/2026-01-01-raw.jpg", base64: Buffer.from("raw bytes").toString("base64") })).status).toBe(403);
    expect((await call("PUT", "file", { path: "site/moments/2026-01-01-raw.jpg", text: "x" })).status).toBe(403);
    expect((await call("PUT", "file", { path: "site/data/hours.yml", base64: Buffer.from("a: 1").toString("base64") })).status).toBe(400);
    expect((await call("PUT", "file", { path: "site/moments/IMG_1.HEIC", text: "x" })).status).toBe(403);
    expect(existsSync(join(root, "site/moments/2026-01-01-raw.jpg"))).toBe(false);
    expect((await state()).changes.map((c) => c.path)).toEqual(before);
  });

  test("Publish from the screen: the change goes out on an edit/ branch, is merged, and the folder is back on main with nothing left to publish", async () => {
    expect((await state()).changes.map((c) => c.path)).toEqual(["site/data/hours.yml"]);
    const res = await call("POST", "publish");
    expect(res.status).toBe(202);
    const result = await studio.published();
    expect(result).toMatchObject({ ok: true, state: "live", description: "Opening hours updated", pull: { number: 21 } });
    const after = await state();
    expect(after.publish.steps).toEqual(["access", "branch", "commit", "push", "pull", "checks", "merge", "sync"]);
    expect(after.branch).toBe("main");
    expect(after.changes).toEqual([]);
    expect(gh.calls.at(-1)).toMatch(/^merge #21 edit\/\d{4}-\d{2}-\d{2}-opening-hours-updated$/);
    expect(sh(bare, "log", "-1", "--format=%s", "main").trim()).toBe("Opening hours updated");
    // 11:40 where the hand edit test ran before this one (macOS), 11:35 where it is skipped.
    expect(hoursFile()).toMatch(/11:(35|40)/);
    const { entries } = await (await call("GET", "history")).json();
    expect(entries.map((e: { what: string }) => e.what)).toEqual(["Opening hours updated"]);
    expect(entries[0]).toMatchObject({ pull: null, live: true, notes: [expect.stringContaining("Opening hours now:")] });
    expect(JSON.stringify(after)).not.toContain(DUMMY_TOKEN);
  }, 60_000);

  test("a change GitHub holds back: it is listed as sent, only newer edits count as new, and the folder comes home once it is merged there", async () => {
    gh = fakeGitHub(bare, { publish: async () => { throw new GitHubError(405, "GitHub said no (405): a review is needed"); } });
    const README = join(root, "site", "events", "README.md");
    writeFileSync(README, readFileSync(README, "utf8") + "\nOne more line.\n");
    expect((await call("POST", "publish")).status).toBe(202);
    expect(await studio.published()).toMatchObject({ ok: true, state: "waiting", detail: "GitHub said no (405): a review is needed" });
    const sha = sh(root, "rev-parse", "HEAD").trim();
    const pull = gh.pulls[0]!;
    // The look that the publish itself started may still be asking: it ends before the pull request gets its commit.
    await studio.look();
    pull.head.sha = sha;
    await studio.look();
    const waiting = await state();
    expect(waiting.branch).toMatch(/^edit\//);
    expect(waiting.held).toEqual({ state: "open", pull: { number: pull.number, url: pull.html_url } });
    expect(waiting.changes).toEqual([{ path: "site/events/README.md", status: "modified", publishable: true, sent: true }]);

    // Edited again while it waits: that file is new again, and a second one beside it.
    writeFileSync(join(root, "site", "data", "hours.yml"), hoursFile().replace(/11:(35|40)/, "11:50"));
    expect((await state()).changes.map((c) => [c.path, c.sent])).toEqual([["site/data/hours.yml", false], ["site/events/README.md", true]]);

    // Merged by someone on GitHub: a squash on main, the branch removed.
    const squash = sh(bare, "commit-tree", `${sha}^{tree}`, "-p", "refs/heads/main", "-m", "Events updated").trim();
    sh(bare, "update-ref", "refs/heads/main", squash);
    sh(bare, "update-ref", "-d", `refs/heads/${waiting.branch}`);
    Object.assign(pull, { state: "closed", merged_at: "2026-12-05T19:00:00Z" });
    await studio.look();
    const home = await state();
    expect(home.branch).toBe("main");
    expect(home.held).toBeNull();
    expect(home.publish.result).toMatchObject({ ok: true, state: "live", pull: { number: pull.number } });
    expect(home.changes).toEqual([{ path: "site/data/hours.yml", status: "modified", publishable: true, sent: false }]);
    expect(sh(root, "branch", "--format=%(refname:short)").trim()).toBe("main");
    await studio.settled();
  }, 60_000);

  // ---------- following the other Mac while the Studio is open ----------

  let other = "";
  /** The other Mac: its own clone of "GitHub", brought up to main, changed, and published straight to main. */
  function otherMac(change: (dir: string) => void, message = "Published from the other Mac"): string {
    if (!other) {
      other = join(temp(), "other");
      sh(dirname(other), "clone", "--quiet", bare, other);
    } else {
      sh(other, "fetch", "--quiet", bare, "main");
      sh(other, "reset", "--quiet", "--hard", "FETCH_HEAD");
    }
    change(other);
    sh(other, "add", "-A");
    sh(other, "commit", "--quiet", "-m", message);
    sh(other, "push", "--quiet", bare, "HEAD:refs/heads/main");
    return sh(other, "rev-parse", "HEAD").trim();
  }
  const edit = (dir: string, path: string, change: (text: string) => string) => writeFileSync(join(dir, path), change(readFileSync(join(dir, path), "utf8")));
  const HOURS_PATH = "site/data/hours.yml";
  const EVENTS_README = "site/events/README.md";

  test("C142, C143: what the other Mac published arrives while the Studio is open: the folder is on the new main, the screen is told, the preview is rebuilt, and the unpublished change here is untouched", async () => {
    const mine = hoursFile();
    expect((await state()).changes.map((c) => c.path)).toEqual([HOURS_PATH]);
    const to = otherMac((dir) => edit(dir, EVENTS_README, (text) => text + "\nFrom the other Mac.\n"));
    const told = nextEvent("state");
    const reload = nextEvent("reload");
    await Bun.sleep(100);
    expect(await studio.follow()).toMatchObject({ state: "moved", to, kept: [] });
    expect(await told).toBe(true);
    expect(await reload).toBe(true);
    const now = await state();
    expect(now.head).toBe(to);
    expect(now.branch).toBe("main");
    expect(now.follow).toEqual({ note: null, restart: false, problem: null });
    expect(readFileSync(join(root, EVENTS_README), "utf8")).toContain("From the other Mac.");
    expect(hoursFile()).toBe(mine);
    expect(now.changes).toEqual([{ path: HOURS_PATH, status: "modified", publishable: true, sent: false }]);
    await studio.settled();
    expect((await state()).build.status).toBe("ok");
  }, 60_000);

  test("C145: the same line changed here and on the other Mac: its line stands, and the state carries a note that names the file in plain words until it is closed", async () => {
    const mine = hoursFile();
    expect(mine).toContain("11:50");
    const to = otherMac((dir) => edit(dir, HOURS_PATH, (text) => text.replace(/11:(35|40)/, "12:15")));
    const found = await studio.follow();
    expect(found).toMatchObject({ state: "moved", to, kept: [{ path: HOURS_PATH, status: "modified", how: "lines" }] });
    expect(hoursFile()).toContain("12:15");
    expect(hoursFile()).not.toContain("11:50");
    const first = await state();
    const note = first.follow.note!;
    expect(note.files).toHaveLength(1);
    expect(noteLines(note, en)).toEqual([{ what: "Opening hours updated", path: "data/hours.yml", how: en.follow_how_lines, copy: en.follow_copy(note.files[0]!.copy!) }]);
    expect(en.follow_how_lines).toBe("The lines you both changed now read as the other Mac wrote them. The rest of your change is still here.");
    // What was typed here is not gone: the copy holds it, where git and Publish do not look.
    expect(readFileSync(join(root, note.files[0]!.copy!), "utf8")).toBe(mine);
    expect(note.files[0]!.copy!.startsWith(".cache/studio/kept/")).toBe(true);
    expect(first.changes).toEqual([]);
    // It stays: through another look, another state (a reload of the screen asks for exactly that), and on disk for the next start.
    expect(await studio.follow()).toEqual({ state: "current" });
    expect((await state()).follow.note).toEqual(note);
    expect(JSON.parse(readFileSync(join(root, ".cache", "studio", "follow-note.json"), "utf8"))).toEqual(note);
    // The screen draws it from the state, with its own Close.
    const screen = await (await fetch(`${at}/_studio/app.js`)).text();
    expect(screen).toContain("follow/close");
    expect(screen).toContain(en.follow_title);
    // Closed by the person: gone from the state and the disk; the copy stays.
    expect((await call("POST", "follow/close")).status).toBe(200);
    expect((await state()).follow.note).toBeNull();
    expect(existsSync(join(root, ".cache", "studio", "follow-note.json"))).toBe(false);
    expect(existsSync(join(root, note.files[0]!.copy!))).toBe(true);
    await studio.settled();
  }, 60_000);

  test("C148: Publish looks for a newer main first: a change the other Mac published a moment ago is under this one, not rolled back by it", async () => {
    gh = fakeGitHub(bare);
    const theirs = otherMac((dir) => edit(dir, EVENTS_README, (text) => text + "\nA second line from the other Mac.\n"));
    edit(root, HOURS_PATH, (text) => text.replace("12:15", "12:30"));
    expect(sh(root, "rev-parse", "HEAD").trim()).not.toBe(theirs);
    expect((await call("POST", "publish")).status).toBe(202);
    expect(await studio.published()).toMatchObject({ ok: true, state: "live", description: "Opening hours updated" });
    const main = sh(bare, "rev-parse", "refs/heads/main").trim();
    // The fake GitHub "merges" by putting main on the pushed commit: built on an old state, that would have thrown the other Mac's line away.
    expect(sh(bare, "rev-parse", "main^").trim()).toBe(theirs);
    expect(sh(bare, "show", `main:${EVENTS_README}`)).toContain("A second line from the other Mac.");
    expect(sh(bare, "show", `main:${HOURS_PATH}`)).toContain("12:30");
    expect(sh(bare, "show", "--name-only", "--format=", "main").trim()).toBe(HOURS_PATH);
    const after = await state();
    expect(after.head).toBe(main);
    expect(after.changes).toEqual([]);
    expect(after.follow.note).toBeNull();
  }, 60_000);

  test("C148: when that look finds the other Mac changed the same thing, nothing goes out: the note comes first, and Publish can be pressed again", async () => {
    gh = fakeGitHub(bare);
    otherMac((dir) => edit(dir, HOURS_PATH, (text) => text.replace("12:30", "13:00")));
    edit(root, HOURS_PATH, (text) => text.replace("12:30", "13:30"));
    const res = await call("POST", "publish");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, reason: "other_mac" });
    const now = await state();
    expect(now.publish).toMatchObject({ running: false, result: { ok: false, reason: "other_mac" } });
    expect(now.follow.note!.files.map((f) => [f.path, f.how])).toEqual([[HOURS_PATH, "lines"]]);
    expect(now.branch).toBe("main");
    expect(gh.calls).toEqual([]);
    expect(sh(bare, "for-each-ref", "--format=%(refname)").trim()).toBe("refs/heads/main");
    expect(hoursFile()).toContain("13:00");
    expect(readFileSync(join(root, now.follow.note!.files[0]!.copy!), "utf8")).toContain("13:30");
    expect((await call("POST", "follow/close")).status).toBe(200);
    await studio.settled();
  }, 60_000);

  test("C149 ANTI: the follow never runs while a publish runs, and two follows are one run", async () => {
    const during: unknown[] = [];
    gh = fakeGitHub(bare, { check: async () => {
      during.push(await studio.follow(), (await state()).publish.running);
      return "passed";
    } });
    edit(root, HOURS_PATH, (text) => text.replace("13:00", "14:00"));
    expect((await call("POST", "publish")).status).toBe(202);
    expect(await studio.published()).toMatchObject({ ok: true, state: "live" });
    expect(during).toEqual([{ state: "away" }, true]);
    // Asked twice at once: the second call gets the first run's answer, the very same one.
    const to = otherMac((dir) => edit(dir, EVENTS_README, (text) => text + "\nA third line.\n"));
    const [a, b] = await Promise.all([studio.follow(), studio.follow()]);
    expect(a).toMatchObject({ state: "moved", to });
    expect(b).toBe(a);
    await studio.settled();
  }, 60_000);

  test("C142: the clock: every 3 minutes unless told otherwise, and a Studio left open picks up the other Mac's change by itself", async () => {
    expect(FOLLOW_MS).toBe(3 * 60_000);
    await studio.stop();
    studio = await startStudio({ root, port: 0, events: FEED, remote: bare, keys, github: () => gh.github, open: (url) => void opened.push(url), translate: fakeTranslator(), followMs: 40 });
    at = `http://127.0.0.1:${studio.port}`;
    await studio.firstBuild;
    const to = otherMac((dir) => edit(dir, EVENTS_README, (text) => text + "\nA fourth line, seen by the clock.\n"));
    for (let tries = 0; tries < 400 && (await state()).head !== to; tries++) await Bun.sleep(25);
    expect((await state()).head).toBe(to);
    expect(readFileSync(join(root, EVENTS_README), "utf8")).toContain("seen by the clock");
    await studio.settled();
  }, 60_000);

  test("C149 ANTI: main brings a newer Studio: the folder does not move while it runs, and the state says a restart is needed", async () => {
    const before = await state();
    expect(before.follow.restart).toBe(false);
    const mine = hoursFile().replace("14:00", "15:00");
    writeFileSync(join(root, HOURS_PATH), mine);
    otherMac((dir) => {
      edit(dir, "src/studio/version.json", (text) => text.replace(/"version": "[^"]+"/, '"version": "9.9.9"'));
      edit(dir, HOURS_PATH, (text) => text.replace("14:00", "16:30"));
    }, "Studio 9.9.9");
    for (let tries = 0; tries < 400 && !(await state()).follow.restart; tries++) await Bun.sleep(25);
    const now = await state();
    expect(now.follow).toEqual({ note: null, restart: true, problem: null });
    expect(now.head).toBe(before.head);
    expect(sh(root, "rev-parse", "HEAD").trim()).toBe(before.head);
    expect(hoursFile()).toBe(mine);
    expect(readFileSync(join(root, "src", "studio", "version.json"), "utf8")).not.toContain("9.9.9");
    expect(en.follow_restart).toContain("Quit the Studio and open it again");
  }, 60_000);
});

describe("studio: the command", () => {
  test("a taken port is said plainly and the command ends", async () => {
    const holder = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("taken") });
    try {
      const run = Bun.spawnSync([process.execPath, join("src", "studio", "server.ts"), "--port", String(holder.port), "--offline"], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
      expect(run.exitCode).toBe(1);
      expect(run.stderr.toString()).toContain(`Port ${holder.port} on 127.0.0.1 is taken`);
    } finally {
      await holder.stop(true);
    }
  }, 30_000);

  test("it stops when its standard input closes, which is how the app lets go of it", async () => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const proc = Bun.spawn([process.execPath, join("src", "studio", "server.ts"), "--port", String(port), "--lifeline", "--offline", "--events", join("test", "fixtures", "iyf-events.json")], { cwd: ROOT, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    let up = false;
    for (let i = 0; i < 100 && !up; i++) {
      await Bun.sleep(100);
      up = await fetch(`http://127.0.0.1:${port}/_studio/`).then((r) => r.status === 200, () => false);
    }
    expect(up).toBe(true);
    proc.stdin.end();
    expect(await Promise.race([proc.exited, Bun.sleep(10_000).then(() => "still running")])).toBe(0);
    expect(await fetch(`http://127.0.0.1:${port}/_studio/`).then(() => true, () => false)).toBe(false);
  }, 40_000);
});

// ---------- what exactly changed ----------

describe("studio: the lines under a publish", () => {
  const { detailLines } = require("../src/studio/detail") as typeof import("../src/studio/detail");
  const moment = '---\ndate: 2026-11-21\nalbum: comedy\ncaption:\n  en: "Open mic night"\n  de: "Open Mic"\nalt:\n  en: "A comedian on the small stage."\n  de: "Eine Komikerin auf der kleinen Bühne."\n---\n';
  const albums = (...a: [string, string][]) => `albums:\n${a.map(([slug, en]) => `  - slug: ${slug}\n    title: { en: "${en}", de: "${en}" }\n`).join("")}`;

  test("a photo is told once with its file, caption, album and what it shows; an album by its title", () => {
    expect(detailLines([
      { path: "site/moments/2026-11-21-open-mic.jpg", status: "added", before: null, after: null },
      { path: "site/moments/2026-11-21-open-mic.md", status: "added", before: null, after: moment },
      { path: "site/data/albums.yml", status: "modified", before: albums(["bar", "Behind the bar"], ["old", "Old"]), after: albums(["bar", "At the bar"], ["comedy", "Comedy"]) },
    ], { comedy: "Comedy" })).toEqual([
      'Photo added: `2026-11-21-open-mic.jpg`, "Open mic night", album "Comedy". Shows: "A comedian on the small stage."',
      'Album renamed: "Behind the bar" is now "At the bar"',
      'Album added: "Comedy" (`comedy`)',
      'Album removed: "Old" (`old`)',
    ]);
    // The cut of a new picture is not a line of its own; the cut of a picture that was there is.
    const cut = (after: string) => detailLines([{ path: "site/data/focus.yml", status: "modified", before: '"photos/a.jpg": [0.5, 0.5]\n', after }, { path: "site/moments/n.jpg", status: "added", before: null, after: null }]);
    expect(cut('"photos/a.jpg": [0.5, 0.5]\n"moments/n.jpg": [0.2, 0.3]\n')).toEqual(["Photo added: `n.jpg`"]);
    expect(cut('"photos/a.jpg": [0.1, 0.5]\n"moments/n.jpg": [0.2, 0.3]\n')).toEqual(["Where a picture is cut updated: photos/a.jpg", "Photo added: `n.jpg`"]);
    expect(detailLines([{ path: "site/moments/x.md", status: "removed", before: moment, after: null }, { path: "site/moments/x.jpg", status: "removed", before: null, after: null }])).toEqual(['Photo removed: `x.jpg`, "Open mic night", album "comedy"']);
  });

  test("hours, events, drinks and venue details are named; anything else keeps its path", () => {
    const menu = (price: number, extra = "") => `seasons:\n  - slug: s\n    name: { en: S }\n    drinks: [lazy-monkey]\ndrinks:\n  - slug: lazy-monkey\n    name: "Lazy Monkey"\n    price_chf: ${price}\n${extra}`;
    expect(detailLines([
      { path: "site/data/hours.yml", status: "modified", before: null, after: 'regular:\n  - days: [mo, tu]\n    open: "16:00"\n    close: null\n  - days: [su]\n    closed: true\nexceptions:\n  - date: 2026-12-25\n    closed: true\n' },
      { path: "site/events/quiz.md", status: "added", before: null, after: '---\ntitle: "Quiz at ROBIN\'s"\nname: "Quiz"\ndate: 2026-12-03\nfrom: "19:30"\nticket_url: "https://example.org/t"\n---\n' },
      { path: "site/events/pong.md", status: "removed", before: '---\ntitle: "Beer Pong"\nevery: we\n---\n', after: null },
      { path: "site/data/menu.yml", status: "modified", before: menu(18), after: menu(19, '  - slug: new-one\n    name: "New One"\n    price_chf: 16\n') },
      { path: "site/data/site.yml", status: "modified", before: "phone: a\ncity: z\n", after: "phone: b\ncity: z\n" },
      { path: "site/photos/menu-new-one.jpg", status: "added", before: null, after: null },
      { path: "site/data/i18n.yml", status: "modified", before: null, after: null },
    ])).toEqual([
      "Opening hours now: mo tu 16:00 to late; su closed",
      "Exception on 2026-12-25: closed",
      'Event added: "Quiz", 2026-12-03 at 19:30, tickets at https://example.org/t',
      'Event removed: "Beer Pong", every we',
      'Drink updated: "Lazy Monkey", CHF 19',
      'Drink added: "New One", CHF 16',
      "Venue details updated: phone",
      "Picture added: `menu-new-one.jpg`",
      "`site/data/i18n.yml` (modified)",
    ]);
  });

  test("ANTI: a text from a file cannot break out of its line or open a code block, and a broken file still gives a line", () => {
    const bad = '---\ncaption:\n  en: "one\\ntwo ``` @someone"\n---\n';
    const [line] = detailLines([{ path: "site/moments/a.md", status: "modified", before: null, after: bad }]);
    expect(line).toBe('Photo updated: `a.jpg`, "one two @ someone"');
    expect(detailLines([{ path: "site/data/menu.yml", status: "modified", before: ": : :", after: "[" }])).toEqual(["Menu updated"]);
  });
});

// ---------- the mark on a preview page ----------

describe("studio: a preview page says that it is the local copy", () => {
  const { previewMark, RELOAD_SCRIPT } = require("../src/studio/server") as typeof import("../src/studio/server");
  test("the words lead the tab's title and sit in a pill that lets clicks through, before the reload script", () => {
    const html = previewMark('<html lang="en"><head><title>ROBIN\'s Bar</title></head><body><h1>Hi</h1></body></html>', STRINGS.preview_mark);
    expect(html).toContain("<title>Local preview · ROBIN's Bar</title>");
    expect(html).toContain('<div class="studio-preview-pill" role="note">Local preview</div>');
    expect(html).toContain("pointer-events:none");
    expect(html.indexOf("studio-preview-pill")).toBeLessThan(html.indexOf(RELOAD_SCRIPT));
    expect(html.endsWith(RELOAD_SCRIPT + "</body></html>")).toBe(true);
    // No raw colour: the pill uses the site's own tokens.
    expect(html).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
  });
  test("ANTI: the words cannot bring markup along, and a page without a body or a title still gets its mark", () => {
    expect(previewMark("<p>x</p>", '<script>alert(1)</script>"')).not.toContain("<script>alert");
    expect(previewMark("<p>x</p>", "Local preview")).toContain("studio-preview-pill");
  });
});
