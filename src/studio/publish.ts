// Publish: the working copy's content changes become a branch, a commit, a pull
// request and a merge, for everyone whose key may write. Everything that touches git or GitHub comes in
// as an interface, so the order of the steps and every refusal is tested with fakes.
//
// Rules this file holds:
// - nothing is staged, committed or pushed unless every changed path is inside inEditScope;
// - only a branch named edit/... is ever pushed, never main, never gh-pages;
// - files are staged by name;
// - a failure never throws work away: before the commit the edits stay in the working
//   copy, after it they stay committed on the local edit/ branch, and the next Publish
//   carries on from there (same branch, same pull request);
// - a change that is sent but not live is looked after: `settle` asks GitHub what became
//   of it and brings the folder back to main once it is merged.
import { inEditScope } from "../scope";
import { GitHubError, type Pull } from "../github";
import { branchName, describeChanges, publishNotes, type FileChange } from "./describe";

export interface PublishGit {
  /** The branch the working copy is on. */
  branch(): Promise<string>;
  /** Every difference between the working copy and origin/main: committed, staged, unstaged and new files. */
  changes(): Promise<FileChange[]>;
  /** The part of it that is not committed yet. */
  uncommitted(): Promise<FileChange[]>;
  /** True when the name is taken, on this Mac or on GitHub. */
  branchExists(name: string): Promise<boolean>;
  /** A new branch from the current state; the edits come along. */
  createBranch(name: string): Promise<void>;
  stage(paths: string[]): Promise<void>;
  /** `author` is used only when git has no name configured. */
  commit(message: string, author: { name: string; email: string }): Promise<void>;
  head(): Promise<string>;
  push(branch: string): Promise<void>;
  fetchMain(): Promise<void>;
  switchTo(branch: string): Promise<void>;
  /** Move the local main up to origin/main; refuses when main has commits of its own. */
  fastForwardMain(): Promise<void>;
  deleteBranch(name: string): Promise<void>;
  /** Move the local main up to origin/main while another branch is checked out; refuses when main has commits of its own. */
  catchUpMain(): Promise<void>;
}

export type CheckState = "waiting" | "passed" | "failed";
export interface PublishGitHub {
  access(): Promise<{ login: string; canWrite: boolean }>;
  editPulls(): Promise<Pull[]>;
  /** The newest pull request from that branch, open or not. */
  pullOf(branch: string): Promise<Pull | null>;
  openPull(branch: string, base: string, title: string, body: string): Promise<Pull>;
  /** Where the required `build` check of a commit stands. */
  check(sha: string): Promise<CheckState>;
  /** Squash and merge exactly that commit, then remove the branch on GitHub. */
  publish(n: number, branch: string, sha: string): Promise<void>;
}

export type Step = "access" | "branch" | "commit" | "push" | "pull" | "checks" | "merge" | "sync";
export type FailReason = "nothing" | "out_of_scope" | "wrong_branch" | "no_key" | "no_write" | "git" | "github" | "check_failed" | "check_timeout" | "busy" | "build" | "key_rights" | "other_mac";
export type PullRef = { number: number; url: string };
export type PublishResult =
  | { ok: true; state: "live" | "waiting"; description: string; pull: PullRef; syncProblem?: string; detail?: string }
  | { ok: false; reason: FailReason; detail?: string; pull?: PullRef };

export type PublishDeps = {
  git: PublishGit;
  github: PublishGitHub;
  report: (step: Step) => void;
  /** One plain line per thing that changed, for the commit and the pull request; without it the paths are listed. */
  details?: () => Promise<string[]>;
  now?: Date;
  sleep?: (ms: number) => Promise<void>;
  /** How often and how long to ask for the check: every 10 s for 15 minutes unless told otherwise. */
  pollMs?: number;
  patienceMs?: number;
};

const MAIN = "main";
const isEditBranch = (name: string) => /^edit\/[^/].*/.test(name);
const plain = (error: unknown) => (error instanceof Error ? error.message : String(error)).trim();

export async function publish(deps: PublishDeps): Promise<PublishResult> {
  const { git, github, report } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  let pull: PullRef | undefined;
  const fail = (reason: FailReason, detail?: string): PublishResult => ({ ok: false, reason, ...(detail ? { detail } : {}), ...(pull ? { pull } : {}) });
  try {
    const start = await git.branch();
    const resume = isEditBranch(start);
    if (start !== MAIN && !resume) return fail("wrong_branch", start);

    const changes = await git.changes();
    if (!changes.length) return fail("nothing");
    const outside = changes.filter((c) => !inEditScope(c.path));
    if (outside.length) return fail("out_of_scope", outside.map((c) => c.path).join(", "));
    const description = describeChanges(changes);

    // Asked before the commit: afterwards the working copy no longer differs from it.
    const notes = publishNotes(changes, await deps.details?.().catch(() => []));

    report("access");
    const who = await github.access();
    if (!who.canWrite) return fail("no_write", who.login);

    let branch = start;
    if (!resume) {
      report("branch");
      branch = branchName(deps.now ?? new Date(), description);
      if (await git.branchExists(branch)) branch = branchName(deps.now ?? new Date(), description, (deps.now ?? new Date()).toISOString().slice(11, 19).replace(/:/g, ""));
      await git.createBranch(branch);
    }

    const pending = await git.uncommitted();
    if (pending.length) {
      report("commit");
      try {
        // By name, and once more through the scope rule: `pending` is a part of `changes`,
        // but nothing outside the scope may reach the index even if that ever stops being true.
        const names = pending.map((c) => c.path);
        if (names.some((p) => !inEditScope(p))) throw new Error("a file outside the content folders changed while publishing");
        await git.stage(names);
        await git.commit(resume ? describeChanges(pending) : `${description}\n\n${notes}`, { name: who.login, email: `${who.login}@users.noreply.github.com` });
      } catch (error) {
        // Nothing is committed: go back to where we started, the edits stay in the folder.
        if (!resume) await git.switchTo(start).then(() => git.deleteBranch(branch)).catch(() => undefined);
        throw error;
      }
    }

    if (!isEditBranch(branch)) throw new Error(`refusing to push the branch ${branch}`);
    report("push");
    await git.push(branch);
    const sha = await git.head();

    report("pull");
    const body = `Published from the Studio by @${who.login}.\n\n${notes}\n`;
    const found = (await github.editPulls()).find((p) => p.head.ref === branch) ?? (await github.openPull(branch, MAIN, description, body));
    pull = { number: found.number, url: found.html_url };

    report("checks");
    const patience = deps.patienceMs ?? 15 * 60_000;
    const pollMs = deps.pollMs ?? 10_000;
    let state: CheckState = "waiting";
    for (let waited = 0; ; waited += pollMs) {
      state = await github.check(sha);
      if (state !== "waiting" || waited >= patience) break;
      await sleep(pollMs);
    }
    if (state === "failed") return fail("check_failed");
    if (state === "waiting") return fail("check_timeout");

    report("merge");
    try {
      await github.publish(pull.number, branch, sha);
    } catch (error) {
      // 405 is GitHub holding the change back (a rule asks for more). It is sent and waits there.
      if (error instanceof GitHubError && error.status === 405) return { ok: true, state: "waiting", description, pull, detail: plain(error) };
      throw error;
    }

    // It is live from here on. What follows only tidies this Mac, so a problem is a note, not a failure.
    report("sync");
    try {
      await git.fetchMain();
      await git.switchTo(MAIN);
      await git.fastForwardMain();
      await git.deleteBranch(branch);
    } catch (error) {
      return { ok: true, state: "live", description, pull, syncProblem: plain(error) };
    }
    return { ok: true, state: "live", description, pull };
  } catch (error) {
    // 403 is GitHub knowing the key and refusing the step: a permission is missing on it.
    if (error instanceof GitHubError && error.status === 403) return fail("key_rights", plain(error));
    return fail(error instanceof GitHubError ? "github" : "git", plain(error));
  }
}

/** What became of the change this folder sent: nothing is waiting (home, none), it waits (open), it was turned down (closed) or it went live and the folder is back on main (landed). */
export type Settled =
  | { state: "home" | "none" }
  | { state: "open" | "closed" | "landed"; pull: PullRef; title: string }
  | { state: "merged"; pull: PullRef; title: string; problem: string };

/**
 * On an edit/ branch, ask GitHub about its pull request. When that was merged (by this
 * Studio in an earlier run, by another person, by hand on GitHub) the folder goes back to
 * an up to date main and the branch is removed. Only a pull request that holds exactly
 * the commit this folder is on counts: a commit made here since is never thrown away.
 */
export async function settle(deps: { git: PublishGit; github: Pick<PublishGitHub, "pullOf"> }): Promise<Settled> {
  const { git, github } = deps;
  const branch = await git.branch();
  if (!isEditBranch(branch)) return { state: "home" };
  const found = await github.pullOf(branch);
  if (!found || found.head.sha !== (await git.head())) return { state: "none" };
  const about = { pull: { number: found.number, url: found.html_url }, title: found.title };
  if (found.merged || found.merged_at) {
    try {
      await git.fetchMain();
      // Main moves first: what was sent is then the same on both sides, so edits made since come along.
      await git.catchUpMain();
      await git.switchTo(MAIN);
      await git.deleteBranch(branch);
    } catch (error) {
      return { state: "merged", ...about, problem: plain(error) };
    }
    return { state: "landed", ...about };
  }
  return { state: found.state === "open" ? "open" : "closed", ...about };
}
