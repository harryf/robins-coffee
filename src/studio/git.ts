// Git for the Studio: the working copy's difference to origin/main, the history, and
// the handful of commands Publish needs. Every command is an argument array handed to
// Bun.spawn; there is no shell string anywhere.
//
// The GitHub token never appears in a command line or an address. Commands that talk
// to GitHub get it as an Authorization header through git's environment based
// configuration (GIT_CONFIG_COUNT / KEY / VALUE), scoped to github.com.
import { inEditScope } from "../scope";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, realpath, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { FileChange, Status } from "./describe";
import type { FollowGit } from "./follow";
import { HISTORY_FORMAT, HISTORY_SCAN, parseHistory, type HistoryEntry } from "./history";
import type { PublishGit } from "./publish";

/** The content paths: the same reach as inEditScope, as git pathspecs. */
// Plain folders only: every git command here runs with literal paths, so a pattern such as
// an exclude would be read as a file name. The design tokens share site/data; a commit that
// only touched them shows up in the history, which is harmless.
export const SCOPE_PATHSPEC = ["site/content", "site/moments", "site/events", "site/photos", "site/data"];
const MAIN_REF = "refs/remotes/origin/main";
/** Where a follow copies the local version of a file before the other Mac's version takes its place. Under .cache/, which git ignores. */
export const KEPT_DIR = join(".cache", "studio", "kept");

export class GitError extends Error {}
/** A restore that was not started; the message is a key the screen has words for. */
export class RestoreRefused extends Error {}

/** What a command that talks to GitHub gets in its environment, and nothing else carries the token. */
export function authEnv(token: string | null): Record<string, string> {
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: "0" };
  if (!token) return env;
  return {
    ...env,
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraHeader",
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${btoa(`x-access-token:${token}`)}`,
    // No helper is asked, so a stored login can neither win over the key nor be overwritten.
    GIT_CONFIG_KEY_1: "credential.helper",
    GIT_CONFIG_VALUE_1: "",
  };
}

const statusOf = (letter: string): Status => (letter.startsWith("A") ? "added" : letter.startsWith("D") ? "removed" : "modified");

/** `git diff --name-status -z`: status, NUL, path, NUL, and so on. */
export function parseNameStatus(out: string): FileChange[] {
  const parts = out.split("\0").filter((s) => s !== "");
  const changes: FileChange[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) changes.push({ path: parts[i + 1]!, status: statusOf(parts[i]!) });
  return changes;
}

export type GitOptions = {
  /** Where main is fetched from and edit/ branches are pushed to: an https address without any login in it. */
  remote: string;
  /** The GitHub key for commands that reach the remote; asked for each time, never kept here. */
  token?: () => Promise<string | null>;
  /** The git program; a test puts a recording wrapper here. */
  bin?: string;
};

export function studioGit(root: string, options: GitOptions) {
  const bin = options.bin ?? "git";
  const run = async (args: string[], extraEnv: Record<string, string> = {}): Promise<string> => {
    const proc = Bun.spawn([bin, ...args], { cwd: root, env: { ...process.env, GIT_LITERAL_PATHSPECS: "1", ...extraEnv }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new GitError(`git ${args[0]}: ${(err.trim() || out.trim() || `exit ${code}`).split("\n").slice(-3).join(" ")}`);
    return out;
  };
  const ok = (args: string[]) => run(args).then(() => true, () => false);
  const remote = async (args: string[]) => run(args, authEnv((await options.token?.()) ?? null));
  /** The commit the working copy and origin/main share: what "live" was when this work started. */
  const base = async () => (await run(["merge-base", MAIN_REF, "HEAD"])).trim();
  const against = async (ref: string): Promise<FileChange[]> => {
    const tracked = parseNameStatus(await run(["diff", "--name-status", "--no-renames", "-z", ref, "--"]));
    const fresh = (await run(["ls-files", "--others", "--exclude-standard", "-z"])).split("\0").filter(Boolean);
    return [...tracked, ...fresh.filter((p) => !tracked.some((c) => c.path === p)).map((path) => ({ path, status: "added" as const }))].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  };

  const git: PublishGit = {
    branch: async () => (await run(["rev-parse", "--abbrev-ref", "HEAD"])).trim(),
    changes: async () => against(await base()),
    uncommitted: () => against("HEAD"),
    async branchExists(name) {
      if (await ok(["show-ref", "--verify", "--quiet", `refs/heads/${name}`])) return true;
      return (await remote(["ls-remote", "--heads", options.remote, `refs/heads/${name}`])).trim() !== "";
    },
    createBranch: async (name) => void (await run(["switch", "-c", name])),
    async stage(paths) {
      if (paths.length) await run(["add", "--", ...paths]);
    },
    async commit(message, author) {
      const named = await ok(["config", "user.name"]);
      const who: Record<string, string> = named ? {} : { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email };
      // Only what this publish staged goes out: something staged earlier by hand, outside the
      // content folders, would otherwise ride along into a public branch.
      const staged = (await run(["diff", "--cached", "--name-only", "--no-renames", "-z"])).split("\0").filter(Boolean);
      const foreign = staged.filter((p) => !inEditScope(p));
      if (foreign.length) throw new GitError(`staged outside the content folders: ${foreign.slice(0, 5).join(", ")}`);
      await run(["commit", "--quiet", "-m", message], who);
    },
    head: async () => (await run(["rev-parse", "HEAD"])).trim(),
    async push(branch) {
      // The second lock on the same door as publish.ts: only an edit/ branch leaves this Mac.
      if (!/^edit\/[^/].*/.test(branch)) throw new GitError(`refusing to push the branch ${branch}`);
      await remote(["push", "--quiet", options.remote, `refs/heads/${branch}:refs/heads/${branch}`]);
    },
    fetchMain: async () => void (await remote(["fetch", "--quiet", options.remote, `+refs/heads/main:${MAIN_REF}`])),
    switchTo: async (branch) => void (await run(["switch", "--quiet", branch])),
    fastForwardMain: async () => void (await run(["merge", "--quiet", "--ff-only", MAIN_REF])),
    deleteBranch: async (name) => void (await run(["branch", "--quiet", "-D", name])),
    // A fetch from the folder itself: git moves a branch that is not checked out only forward.
    catchUpMain: async () => void (await run(["fetch", "--quiet", ".", `${MAIN_REF}:refs/heads/main`])),
  };

  const history = async (): Promise<HistoryEntry[]> => {
    // Every file of every commit is asked for: whether a commit is content only cannot be told from the content paths alone.
    const entries = parseHistory(await run(["log", `-${HISTORY_SCAN}`, "--no-renames", "--name-only", "-z", `--format=${HISTORY_FORMAT}`, MAIN_REF]));
    // The newest row is "what is live" only when no work on the code changed the content after it.
    if (entries[0]) entries[0].live = await ok(["diff", "--quiet", entries[0].sha, MAIN_REF, "--", ...SCOPE_PATHSPEC]);
    return entries;
  };
  /**
   * What a restore may go back to: a commit of origin/main that touched content. Wider than
   * the rows of the history on purpose: the screen offers only the rows, and a restore
   * writes only content files whatever else the commit held.
   */
  const restorable = async (sha: string): Promise<boolean> => (await run(["log", `-${HISTORY_SCAN}`, "--format=%H", MAIN_REF, "--", ...SCOPE_PATHSPEC])).split("\n").includes(sha);
  /** A file of a commit as bytes: a photo is not text. */
  const blob = async (sha: string, path: string): Promise<Uint8Array> => {
    const proc = Bun.spawn([bin, "cat-file", "blob", `${sha}:${path}`], { cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new GitError(`git cat-file: ${err.trim() || `exit ${code}`}`);
    return new Uint8Array(out);
  };
  /** The folder of a content path, really inside site/: a link must not lead a write or a removal out of it. */
  const insideSite = async (path: string): Promise<boolean> => {
    const home = await realpath(join(root, "site")).catch(() => null);
    const dir = await realpath(dirname(join(root, path))).catch(() => null);
    return !!home && !!dir && (dir + "/").startsWith(home + "/");
  };

  /** A command whose exit code is an answer, with its output as bytes. */
  const raw = async (args: string[]): Promise<{ code: number; out: Uint8Array }> => {
    const proc = Bun.spawn([bin, ...args], { cwd: root, env: { ...process.env, GIT_LITERAL_PATHSPECS: "1" }, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const [out, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), proc.exited]);
    return { code, out: new Uint8Array(out) };
  };
  /** A path the follow may write or remove: a content file, in a folder that is really inside site/. */
  const followPath = async (path: string): Promise<string> => {
    if (!inEditScope(path)) throw new GitError(`outside the content folders: ${path}`);
    await mkdir(dirname(join(root, path)), { recursive: true });
    if (!(await insideSite(path))) throw new GitError(`outside the content folders: ${path}`);
    return join(root, path);
  };

  // What follow.ts needs beyond Publish's commands. Nothing here stages, commits or pushes.
  const following: Omit<FollowGit, "branch" | "fetchMain" | "head" | "uncommitted" | "fastForwardMain"> = {
    mainHead: async () => (await run(["rev-parse", MAIN_REF])).trim(),
    isAncestor: (older, newer) => ok(["merge-base", "--is-ancestor", older, newer]),
    incoming: async (from, to) => (await run(["diff", "--name-only", "--no-renames", "-z", from, to, "--"])).split("\0").filter(Boolean),
    blobAt: async (commit, path) => ((await ok(["cat-file", "-e", `${commit}:${path}`])) ? blob(commit, path) : null),
    async onDisk(path) {
      // A link is not a file of the site: it counts as not there, and main's version takes its place.
      const found = await lstat(join(root, path)).catch(() => null);
      return found?.isFile() ? new Uint8Array(await Bun.file(join(root, path)).arrayBuffer()) : null;
    },
    async mergeText(base, ours, theirs) {
      // git merge-file works on files: three throwaway ones in the Mac's temp folder, never the file in the folder.
      const dir = await mkdtemp(join(tmpdir(), "robins-studio-merge-"));
      try {
        const [o, b, t] = [join(dir, "ours"), join(dir, "base"), join(dir, "theirs")];
        await Promise.all([Bun.write(o, ours), Bun.write(b, base), Bun.write(t, theirs)]);
        // The exit code counts the clashes (up to 127); above that git could not merge it (a binary file says 255).
        const plain = await raw(["merge-file", "-p", o, b, t]);
        if (plain.code === 0) return { text: plain.out, clashes: false };
        if (plain.code > 127) return null;
        const won = await raw(["merge-file", "-p", "--theirs", o, b, t]);
        return won.code === 0 ? { text: won.out, clashes: true } : null;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    async keep(stamp, path, bytes) {
      if (!/^[0-9-]+$/.test(stamp) || !inEditScope(path)) throw new GitError(`cannot keep a copy of ${path}`);
      const copy = join(KEPT_DIR, stamp, path);
      // Publish stages by name from git's own list, so a folder git ignores can never ride along. Checked each time, not assumed.
      // (check-ignore refuses to run with literal pathspecs set; the path is digits and a checked content path, no pattern.)
      if (!(await run(["check-ignore", "--quiet", "--", copy], { GIT_LITERAL_PATHSPECS: "0" }).then(() => true, () => false))) throw new GitError(`${KEPT_DIR} is not ignored by git`);
      await mkdir(dirname(join(root, copy)), { recursive: true });
      await Bun.write(join(root, copy), bytes);
      return copy;
    },
    async unkeep(stamp, path) {
      if (!/^[0-9-]+$/.test(stamp) || !inEditScope(path)) return;
      await rm(join(root, KEPT_DIR, stamp, path), { force: true });
      // Folders left empty go too, up to the one of this follow; rmdir refuses one that still holds a copy.
      for (let dir = dirname(join(KEPT_DIR, stamp, path)); dir.startsWith(join(KEPT_DIR, stamp)); dir = dirname(dir)) if (!(await rmdir(join(root, dir)).then(() => true, () => false))) break;
    },
    async setAside(paths) {
      for (const path of paths) {
        const file = await followPath(path);
        // As discard does it, but back to HEAD: the index and the folder both, so the fast forward finds nothing in its way.
        if (await ok(["cat-file", "-e", `HEAD:${path}`])) await run(["restore", "--source=HEAD", "--staged", "--worktree", "--", path]);
        else {
          await run(["rm", "--quiet", "--cached", "--ignore-unmatch", "--", path]);
          await rm(file, { force: true });
        }
      }
    },
    async put(path, bytes) {
      const file = await followPath(path);
      // A link standing where the file should be is taken away first: the write must land here, not where it points.
      if (!bytes || (await lstat(file).catch(() => null))?.isSymbolicLink()) await rm(file, { force: true });
      if (bytes) await Bun.write(file, bytes);
    },
  };

  return {
    ...git,
    ...following,
    /**
     * The content files of the working copy as they were at one commit of the history:
     * changed files written back, files added since removed, files removed since brought
     * back. Only paths inside the edit scope are read, written or removed. Nothing is
     * staged or committed and no branch moves, so the result is an unpublished change
     * like any other. Refused (RestoreRefused) while other unpublished changes exist and
     * for a commit that is not a content change on origin/main.
     */
    async restoreContent(sha: string): Promise<{ changed: number; back: number; removed: number }> {
      if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha) || !(await restorable(sha))) throw new RestoreRefused("restore_unknown");
      if ((await against(await base())).length) throw new RestoreRefused("restore_changes");
      // What the commit holds: ordinary files only, never a link or a nested repository.
      const then = new Set<string>();
      for (const row of (await run(["ls-tree", "-r", "-z", sha, "--", "site"])).split("\0")) {
        const found = /^(100644|100755) blob [0-9a-f]+\t(.+)$/s.exec(row);
        if (found && inEditScope(found[2]!)) then.add(found[2]!);
      }
      const now = (await run(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "site"])).split("\0").filter((p) => p && inEditScope(p) && existsSync(join(root, p)));
      const count = { changed: 0, back: 0, removed: 0 };
      for (const path of then) {
        const wanted = await blob(sha, path);
        const there = existsSync(join(root, path));
        if (there && Buffer.from(await Bun.file(join(root, path)).arrayBuffer()).equals(Buffer.from(wanted))) continue;
        await mkdir(dirname(join(root, path)), { recursive: true });
        if (!(await insideSite(path))) throw new GitError(`outside the content folders: ${path}`);
        // A link standing where the file should be is taken away first: the write must land here, not where it points.
        if ((await lstat(join(root, path)).catch(() => null))?.isSymbolicLink()) await rm(join(root, path));
        await Bun.write(join(root, path), wanted);
        there ? count.changed++ : count.back++;
      }
      for (const path of now) {
        if (then.has(path) || !(await insideSite(path))) continue;
        await rm(join(root, path));
        count.removed++;
      }
      return count;
    },
    /** A file as origin/main had it when this work started, or null when it was not there. */
    async liveText(path: string): Promise<string | null> {
      return run(["show", `${await base()}:${path}`]).catch(() => null);
    },
    /** One file back to what is live: restored from git, or removed when it is new. */
    async discard(path: string): Promise<void> {
      const from = await base();
      if (await ok(["cat-file", "-e", `${from}:${path}`])) await run(["restore", `--source=${from}`, "--staged", "--worktree", "--", path]);
      else {
        await run(["rm", "--quiet", "--cached", "--ignore-unmatch", "--", path]);
        if (existsSync(join(root, path))) await rm(join(root, path));
      }
    },
    /** The last 50 commits on origin/main that touched content, newest first. */
    history,
  };
}

export type StudioGit = ReturnType<typeof studioGit>;
