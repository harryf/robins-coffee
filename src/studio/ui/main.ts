// The editing screen's shell: sections on the left, the open section in the middle,
// unpublished changes and Publish on the right. It only draws; every rule lives in the
// server and the pure files next to it. Sections come from the registry in sections.ts.
import { updateLine } from "./system";
import { describeChanges } from "../describe";
import { noteLines } from "../follow";
import type { PublishResult } from "../publish";
import type { StudioState } from "../server";
import { STRINGS as t } from "../strings";
import { h, type Api, type Ctx, type Kid } from "./dom";
import { SECTIONS } from "./sections";

const token = document.querySelector<HTMLMetaElement>('meta[name="studio-token"]')?.content ?? "";
const api: Api = async (method, path, body) => {
  const res = await fetch(`/_studio/api/${path}`, { method, headers: { "X-Studio-Token": token, ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};

let state: StudioState | null = null;
let current = SECTIONS.find((s) => s.id === location.hash.slice(1)) ?? SECTIONS[0]!;
let listeners: ((state: StudioState) => void)[] = [];
let confirming: string | null = null;
let notice: string | null = null;

const app = document.getElementById("app")!;
const nav = h("nav", { class: "side__nav" });
const sideHead = h("p", { class: "side__brand" });
const sideVersion = h("p", { class: "side__version" });
const title = h("h1", { class: "bar__title" });
const buildPill = h("p", { class: "pill", role: "status" });
const previewButton = h("button", { class: "button", type: "button", onclick: () => void api("POST", "open", { path: "/" }) });
const buildProblem = h("section", { class: "problem", hidden: true });
const updateNote = h("section", { class: "notice", role: "status", hidden: true });
const followNote = h("section", { class: "notice notice--kept", role: "alert", hidden: true });
const restartNote = h("p", { class: "muted", role: "status", hidden: true });
const body = h("div", { class: "section" });
const changes = h("aside", { class: "changes" });
app.append(
  h("div", { class: "shell" },
    h("aside", { class: "side" }, h("div", { class: "side__head" }, h("img", { class: "side__logo", src: "/_studio/logo.png", alt: "", width: 48, height: 48 }), sideHead), nav, sideVersion),
    h("main", { class: "main" }, h("header", { class: "bar" }, title, buildPill, previewButton), updateNote, followNote, restartNote, buildProblem, body),
    changes,
  ),
);

const ctx = (): Ctx => ({
  t, api,
  state: () => state,
  onState: (listener) => listeners.push(listener),
});

function openSection() {
  listeners = [];
  body.replaceChildren(current.render(ctx()));
}

function failText(result: Extract<PublishResult, { ok: false }>): string {
  const detail = result.detail ?? "";
  switch (result.reason) {
    case "nothing": return t.fail_nothing;
    case "out_of_scope": return t.fail_out_of_scope(detail);
    case "wrong_branch": return t.fail_wrong_branch(detail);
    case "no_key": return t.fail_no_key;
    case "no_write": return t.fail_no_write(detail);
    case "git": return t.fail_git(detail);
    case "github": return t.fail_github(detail);
    case "key_rights": return t.fail_key_rights(detail);
    case "check_failed": return t.fail_check_failed;
    case "check_timeout": return t.fail_check_timeout;
    case "busy": return t.fail_busy;
    case "build": return t.fail_build;
    case "other_mac": return t.fail_other_mac;
  }
}

/** 75000 ms as "1:15". */
const clock = (ms: number) => `${Math.floor(Math.max(0, ms) / 60000)}:${String(Math.floor(Math.max(0, ms) / 1000) % 60).padStart(2, "0")}`;
// While a publish runs the clock is redrawn each second; nothing else on the screen moves.
setInterval(() => {
  const pub = state?.publish;
  const at = document.querySelector(".steps__clock");
  if (pub?.running && at) at.textContent = t.publish_elapsed(clock(Date.now() - (pub.started ?? Date.now())));
}, 1000);

function drawChanges() {
  const list = state?.changes ?? [];
  const mine = list.filter((c) => c.publishable);
  const outside = list.filter((c) => !c.publishable);
  const running = !!state?.publish.running;
  // A change that waits on GitHub is not "unpublished" again: only what is new since then can be sent.
  const waits = state?.held?.state === "open" ? state.held : null;
  const sent = waits ? mine.filter((c) => c.sent) : [];
  const fresh = waits ? mine.filter((c) => !c.sent) : mine;
  const kids: Kid[] = [h("h2", { class: "changes__title" }, waits ? t.held_title : t.changes_title)];

  const rows = (list: typeof mine, discardable: boolean) => h("ul", { class: "changes__list" }, ...list.map((c) => {
      const name = c.path.replace(/^site\//, "");
      const row = h("li", { class: "change" },
        h("div", { class: "change__text" }, h("span", { class: "change__what" }, describeChanges([c], t)), h("span", { class: "change__path" }, `${name} (${t[`status_${c.status}`]})`)),
      );
      if (!discardable) return row;
      if (confirming === c.path) {
        row.append(h("div", { class: "change__confirm" },
          h("p", {}, t.discard_sure(name)),
          h("button", { class: "button button--danger", type: "button", onclick: async () => {
            confirming = null;
            const res = await api("POST", "discard", { path: c.path });
            notice = res.status === 200 ? null : t.failed(String(res.data.error ?? res.status));
            await refresh();
          } }, t.discard_yes),
          h("button", { class: "button button--quiet", type: "button", onclick: () => { confirming = null; drawChanges(); } }, t.cancel),
        ));
      } else row.append(h("button", { class: "button button--quiet", type: "button", disabled: running, onclick: () => { confirming = c.path; drawChanges(); } }, t.discard));
      return row;
    }));

  if (waits) {
    // The result of a publish in this run carries the same link further down: once is enough.
    kids.push(h("p", { class: "muted" }, t.held_help(waits.pull.number), ...(state?.publish.result?.pull ? [] : [" ", h("a", { href: waits.pull.url, target: "_blank", rel: "noopener" }, t.see_pull)])));
    if (sent.length) kids.push(rows(sent, false));
    if (fresh.length) kids.push(h("h3", { class: "changes__title" }, t.fresh_title), h("p", { class: "changes__summary" }, describeChanges(fresh, t)), rows(fresh, true));
  } else if (!mine.length) kids.push(h("p", { class: "muted" }, t.changes_none));
  else kids.push(h("p", { class: "muted" }, t.changes_summary), h("p", { class: "changes__summary" }, describeChanges(mine, t)), rows(mine, true));
  if (state?.held?.state === "closed" && mine.length) kids.push(h("p", { class: "problem" }, t.held_closed(state.held.pull.number)));

  if (outside.length) kids.push(h("div", { class: "problem" }, h("h3", {}, t.outside_title), h("p", {}, t.outside_help), h("ul", {}, ...outside.map((c) => h("li", { class: "change__path" }, c.path)))));

  // Nothing new since it was sent: no Publish to press twice, only a quiet way to try the last step again.
  const again = !!waits && !fresh.length;
  kids.push(h("button", { class: `button ${again ? "button--quiet" : "button--primary"} changes__publish`, type: "button", disabled: running || !mine.length || outside.length > 0, onclick: async () => {
    notice = null;
    const res = await api("POST", "publish");
    if (res.status !== 202 && res.data.reason !== "build" && res.data.reason !== "other_mac") notice = t.fail_busy;
    await refresh();
  } }, running ? t.publishing : again ? t.held_try : waits ? t.publish_more : t.publish));

  const pub = state?.publish;
  if (pub && (pub.running || pub.result)) {
    // How long it has been, and how long it usually is: a publish waits on GitHub and looks stuck without it.
    if (pub.running) kids.push(h("p", { class: "muted" }, t.publish_takes), h("p", { class: "steps__clock", role: "timer" }, t.publish_elapsed(clock(Date.now() - (pub.started ?? Date.now())))));
    kids.push(h("ol", { class: "steps" }, ...pub.steps.map((step, i) => h("li", { class: i === pub.steps.length - 1 && pub.running ? "steps__now" : "steps__done" }, t[`step_${step}`]))));
    const result = pub.result;
    if (result?.ok) {
      kids.push(h("p", { class: "ok", role: "status" }, result.state === "live" ? t.done_live : t.done_waiting(result.detail ?? ""), pub.started && pub.ended ? ` ${t.publish_took(clock(pub.ended - pub.started))}` : ""));
      if (result.syncProblem) kids.push(h("p", { class: "problem" }, t.done_sync_note(result.syncProblem)));
    } else if (result) kids.push(h("p", { class: "problem", role: "alert" }, failText(result)));
    if (result?.pull) kids.push(h("p", {}, h("a", { href: result.pull.url, target: "_blank", rel: "noopener" }, `${t.see_pull} (#${result.pull.number})`)));
  }
  if (notice) kids.push(h("p", { class: "problem", role: "alert" }, notice));
  changes.replaceChildren(...kids.filter((kid): kid is Node | string => !!kid));
}

/** "ROBIN's Studio was updated to 0.11.0", once per update: closing it tells the server. */
function drawUpdateNote() {
  const version = state?.version;
  const note = version?.notice;
  updateNote.hidden = !note;
  if (!note) return updateNote.replaceChildren();
  updateNote.replaceChildren(...([
    h("p", { class: "notice__text" }, t.notice_updated(note.toVersion, note.fromVersion), " ",
      version?.changelog ? h("a", { href: version.changelog, target: "_blank", rel: "noopener" }, t.version_whats_new) : null),
    note.appRebuilt ? h("p", {}, t.update_done_reopen) : null,
    h("button", { class: "button button--quiet notice__close", type: "button", onclick: async () => {
      updateNote.hidden = true;
      await api("POST", "notice");
      await refresh();
    } }, t.notice_close),
  ] as (HTMLElement | null)[]).filter((kid): kid is HTMLElement => !!kid));
}

/**
 * "The other Mac changed the same thing as you": drawn from the server's state on every
 * redraw, so it stays through a reload until Close tells the server it was read.
 */
function drawFollowNote() {
  const follow = state?.follow;
  restartNote.hidden = !follow?.restart;
  restartNote.textContent = follow?.restart ? t.follow_restart : "";
  const note = follow?.note;
  followNote.hidden = !note;
  if (!note) return followNote.replaceChildren();
  followNote.replaceChildren(
    h("h2", { class: "notice__text" }, t.follow_title),
    h("p", {}, t.follow_help),
    h("ul", { class: "changes__list" }, ...noteLines(note, t).map((line) => h("li", { class: "change__text" },
      h("span", { class: "change__what" }, line.what),
      h("span", { class: "change__path" }, line.path),
      h("span", {}, line.how),
      line.copy ? h("span", { class: "change__path" }, line.copy) : null))),
    h("button", { class: "button button--quiet notice__close", type: "button", onclick: async () => {
      followNote.hidden = true;
      await api("POST", "follow/close");
      await refresh();
    } }, t.follow_close),
  );
}

function draw() {
  drawUpdateNote();
  drawFollowNote();
  document.documentElement.lang = "en";
  document.title = t.app_name;
  sideHead.textContent = t.app_name;
  nav.setAttribute("aria-label", t.nav_label);
  // The version, and one word when the last start could not update: the details are under Settings.
  const versionNow = state?.version;
  const updateNote = updateLine(t, versionNow);
  sideVersion.textContent = versionNow ? t.version_short(versionNow.number) : "";
  sideVersion.title = versionNow ? t.version_line(versionNow.number, versionNow.commit) + (updateNote ? `. ${updateNote.text}` : "") : "";
  sideVersion.dataset.status = updateNote?.tone === "problem" ? "problem" : "ok";
  nav.replaceChildren(...SECTIONS.map((s) => h("button", { class: "side__link", type: "button", "aria-current": s === current ? "page" : undefined, onclick: () => {
    current = s;
    history.replaceState(null, "", `#${s.id}`);
    openSection();
    draw();
  } }, s.title(t))));
  title.textContent = current.title(t);
  previewButton.textContent = t.open_preview;
  previewButton.title = t.preview_hint;
  const build = state?.build;
  buildPill.textContent = !build ? t.loading : build.status === "ok" ? t.build_ok : build.status === "failed" ? t.build_failed : t.build_building;
  buildPill.dataset.status = build?.status ?? "building";
  buildProblem.hidden = build?.status !== "failed";
  if (build?.status === "failed") buildProblem.replaceChildren(h("h2", {}, t.build_failed), h("p", {}, t.build_failed_help), h("pre", {}, build.log));
  drawChanges();
}

let asking = false;
let askAgain = false;
async function refresh() {
  if (asking) {
    askAgain = true;
    return;
  }
  asking = true;
  do {
    askAgain = false;
    const res = await api("GET", "state").catch(() => null);
    if (res?.status === 200) {
      state = res.data as StudioState;
      draw();
      for (const listener of listeners) listener(state);
    }
  } while (askAgain);
  asking = false;
}

openSection();
draw();
void refresh();
const events = new EventSource("/_studio/events");
events.addEventListener("state", () => void refresh());
events.addEventListener("reload", () => void refresh());
