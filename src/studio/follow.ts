// Follow: while the Studio is open, another Mac may publish. This step looks at main
// on GitHub and, when it moved by content only, brings the folder up to it without
// touching what is unpublished here. Where both sides changed the same place the other
// Mac's version is kept, the local one is copied aside first, and the result says which
// files that touched, so the screen can tell the person.
//
// Everything that touches git or the disk comes in as an interface (as in publish.ts),
// so the order of the steps and every refusal is tested with fakes. This file is pure:
// the screen imports its types and the words of the note.
//
// Rules this file holds:
// - only on main: an edit/ branch belongs to `settle` in publish.ts;
// - nothing moves when the incoming commits touch a file that is neither content
//   (inEditScope) nor paperwork (isPaperwork: docs, tests, workflows): that is the
//   Studio's own code, which is updated only at start (update.ts);
// - paperwork comes in with the fast-forward and is never merged or written by hand: when
//   a paperwork file was also changed in this folder nothing moves, as for code;
// - nothing is staged, committed or pushed, and only paths that are inside inEditScope
//   and came in from main are written or removed;
// - a fetch that fails changes nothing and is not an error;
// - the local version of every file both sides changed is copied aside before the
//   folder is touched, so a crash halfway loses nothing that was typed.
import { inEditScope, isPaperwork } from "../scope";
import { describeChanges, type FileChange, type Status } from "./describe";
import type { Strings } from "./strings";

/** A file as bytes, or null when it is not there. */
export type Bytes = Uint8Array | null;

export interface FollowGit {
  /** The branch the working copy is on. */
  branch(): Promise<string>;
  fetchMain(): Promise<void>;
  head(): Promise<string>;
  /** The commit origin/main is on after the fetch. */
  mainHead(): Promise<string>;
  isAncestor(older: string, newer: string): Promise<boolean>;
  /** Every path that differs between the two commits. */
  incoming(from: string, to: string): Promise<string[]>;
  /** What differs from HEAD in the folder: edited, removed and new files. */
  uncommitted(): Promise<FileChange[]>;
  blobAt(commit: string, path: string): Promise<Bytes>;
  onDisk(path: string): Promise<Bytes>;
  /** A three way merge of text where the other side wins every clash; null when it cannot be merged as text. */
  mergeText(base: Uint8Array, ours: Uint8Array, theirs: Uint8Array): Promise<{ text: Uint8Array; clashes: boolean } | null>;
  /** Copies the bytes into a folder git ignores; answers where, from the folder's root. */
  keep(stamp: string, path: string, bytes: Uint8Array): Promise<string>;
  /** Takes such a copy away again: the file turned out to have lost nothing. */
  unkeep(stamp: string, path: string): Promise<void>;
  /** Puts the paths back to what HEAD holds, so main can move over them. */
  setAside(paths: string[]): Promise<void>;
  /** Move the folder up to origin/main; refuses when main has commits of its own. */
  fastForwardMain(): Promise<void>;
  /** Writes a file of the folder, or removes it for null. */
  put(path: string, bytes: Bytes): Promise<void>;
}

/**
 * A file where the other Mac's version was kept: in the lines both changed (lines), as a
 * whole (whole), or by its going because the other Mac removed it (gone). `status` is what
 * the change here was, `copy` where the local version went (null when it was a removal).
 */
export type KeptFile = { path: string; status: Status; how: "lines" | "whole" | "gone"; copy: string | null };

export type Followed =
  /** Not on main, or told not to run: nothing was asked. */
  | { state: "away" }
  /** GitHub could not be reached. */
  | { state: "offline" }
  | { state: "current" }
  /** Main here holds commits GitHub does not have: left alone, as the update at start does. */
  | { state: "diverged" }
  /** Main brings code along (or a doc that was also edited here): nothing moved, the next start takes it. */
  | { state: "restart"; from: string; to: string }
  | { state: "moved"; from: string; to: string; kept: KeptFile[] }
  | { state: "failed"; detail: string };

const MAIN = "main";
const same = (a: Bytes, b: Bytes) => (a === null || b === null ? a === b : a.length === b.length && a.every((byte, at) => byte === b[at]));
/** Text the Studio writes: a page, an event or a data file, without a zero byte in it. */
const isText = (path: string, ...versions: Uint8Array[]) => /\.(md|yml)$/.test(path) && versions.every((v) => !v.includes(0));

/** Kinds of outcome for a file both sides changed: `same` and `both` lose nothing, `lines` and `whole` are told. */
export type Outcome = { how: "same" | "both" | "lines" | "whole"; result: Bytes };

/**
 * One file that changed here and on main. The same change on both sides is no clash.
 * Text is merged, and where both changed the same lines the other side's lines stand.
 * Anything else (a photo, a file one side added or removed) ends as main has it.
 */
export async function decide(path: string, base: Bytes, ours: Bytes, theirs: Bytes, mergeText: FollowGit["mergeText"]): Promise<Outcome> {
  if (same(ours, theirs)) return { how: "same", result: theirs };
  if (base && ours && theirs && isText(path, base, ours, theirs)) {
    const merged = await mergeText(base, ours, theirs).catch(() => null);
    if (merged) return { how: merged.clashes ? "lines" : "both", result: merged.text };
  }
  return { how: "whole", result: theirs };
}

/** A folder name for the copies of one follow: the time, to the second. */
export const stampOf = (now: Date) => now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");

export async function follow(deps: { git: FollowGit; now?: Date }): Promise<Followed> {
  const { git } = deps;
  if ((await git.branch()) !== MAIN) return { state: "away" };
  try {
    await git.fetchMain();
  } catch {
    return { state: "offline" };
  }
  try {
    const from = await git.head();
    const to = await git.mainHead();
    if (from === to) return { state: "current" };
    if (!(await git.isAncestor(from, to))) return { state: "diverged" };
    const incoming = await git.incoming(from, to);
    if (incoming.some((p) => !inEditScope(p) && !isPaperwork(p))) return { state: "restart", from, to };

    const coming = new Set(incoming);
    const both = (await git.uncommitted()).filter((c) => coming.has(c.path));
    // Only content is ever merged or set aside here. A doc edited in this folder waits for the start, like code.
    if (both.some((c) => !inEditScope(c.path))) return { state: "restart", from, to };
    const plans: (Outcome & { change: FileChange; ours: Bytes; theirs: Bytes; copy: string | null })[] = [];
    for (const change of both) {
      const [base, ours, theirs] = [await git.blobAt(from, change.path), await git.onDisk(change.path), await git.blobAt(to, change.path)];
      plans.push({ ...(await decide(change.path, base, ours, theirs, git.mergeText)), change, ours, theirs, copy: null });
    }

    // Every local version is safe on disk before the folder is touched; the ones that lost nothing go again at the end.
    const stamp = stampOf(deps.now ?? new Date());
    for (const plan of plans) if (plan.ours) plan.copy = await git.keep(stamp, plan.change.path, plan.ours);

    await git.setAside(plans.map((p) => p.change.path));
    try {
      await git.fastForwardMain();
    } catch (error) {
      // Main did not move: the local versions go back where they were.
      for (const plan of plans) await git.put(plan.change.path, plan.ours);
      throw error;
    }
    // The folder now holds main's version of each of these; a merged text takes its place.
    for (const plan of plans) if (!same(plan.result, plan.theirs)) await git.put(plan.change.path, plan.result);

    const kept: KeptFile[] = [];
    for (const plan of plans) {
      if (plan.how === "lines" || plan.how === "whole") kept.push({ path: plan.change.path, status: plan.change.status, how: plan.how === "whole" && !plan.theirs ? "gone" : plan.how, copy: plan.copy });
      else if (plan.copy) await git.unkeep(stamp, plan.change.path).catch(() => undefined);
    }
    return { state: "moved", from, to, kept };
  } catch (error) {
    return { state: "failed", detail: (error instanceof Error ? error.message : String(error)).trim() };
  }
}

/** The note the screen shows until it is closed: every file where the other Mac's version was kept since then. */
export type FollowNote = { files: KeptFile[] };

/** A new follow's files join the note; a file named twice keeps its newest entry. */
export function joinNote(note: FollowNote | null, kept: KeptFile[]): FollowNote | null {
  if (!kept.length) return note;
  const fresh = new Set(kept.map((k) => k.path));
  return { files: [...(note?.files ?? []).filter((f) => !fresh.has(f.path)), ...kept] };
}

/** A note read back from disk, or null for anything that is not one. */
export function readNote(data: unknown): FollowNote | null {
  const files = (data as FollowNote | null)?.files;
  if (!Array.isArray(files)) return null;
  const good = files.filter((f): f is KeptFile => typeof f?.path === "string" && inEditScope(f.path) && ["added", "modified", "removed"].includes(f.status) && ["lines", "whole", "gone"].includes(f.how) && (f.copy === null || typeof f.copy === "string"));
  return good.length ? { files: good } : null;
}

/** The note in plain words: one line per file, each saying what it was, where it is, what happened to it and where the local version went. */
export function noteLines(note: FollowNote, t: Strings): { what: string; path: string; how: string; copy: string }[] {
  return note.files.map((f) => ({
    what: describeChanges([{ path: f.path, status: f.status }], t),
    path: f.path.replace(/^site\//, ""),
    how: f.how === "lines" ? t.follow_how_lines : f.how === "gone" ? t.follow_how_gone : f.status === "removed" ? t.follow_how_back : t.follow_how_whole,
    copy: f.copy ? t.follow_copy(f.copy) : "",
  }));
}
