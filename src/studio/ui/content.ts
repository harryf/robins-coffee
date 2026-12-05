// The content screens of the Studio: photos with their albums, the menu, events.
// One shape for all three: the thing to do next is a button at the top and opens its form
// right there; below it is what the site has now, with pictures and dates a person can
// read. A background update redraws the list only, never an open form, so typing is kept.
// They only draw and ask; every rule lives on the server (src/studio/content-api.ts), in
// src/content.ts and in src/studio/calendar.ts. Every word comes from strings.ts.
// A text for the site is typed in English; its other languages are made on this Mac and
// shown in a closed fold under it, where they can be changed by hand.
import { dayShort, dayWords, whenWords, zonedDay, WEEK, type CalendarDay, type CalendarMonth } from "../calendar";
import type { StudioState } from "../server";
import type { Strings } from "../strings";
import { h, readRows, reads, type Ctx, type Kid, type Section } from "./dom";
import { UNITS } from "../../menu";

type Res = { status: number; data: any };
type Texts = { en: string; [lang: string]: string | undefined };
/** What the server says about translating: languages whose pack is missing, and why nothing could be done. */
type Told = { missing?: string[]; note?: string | null };
const problem = (t: Strings, res: Res): HTMLElement => {
  const known = (code: unknown) => (t as unknown as Record<string, unknown>)["e_" + String(code)];
  const lines: string[] = (res.data.problems as string[] | undefined)?.map((p) => String(known(p) ?? p)) ?? [String(known(res.data.error) ?? t.failed(String(res.data.error ?? res.status)))];
  if (res.data.detail) lines.push(String(res.data.detail));
  return h("ul", { class: "problem" }, ...lines.map((line) => h("li", {}, line)));
};
const field = (label: string, ...kids: Kid[]) => h("label", { class: "field" }, h("span", { class: "field__label" }, label), ...kids);
const text = (props: Record<string, unknown> = {}) => h("input", { type: "text", ...props });
const area = () => h("textarea", { rows: 2 });
// The note about missing language packs is said once while the Studio is open.
let toldMissing = false;
/** Why nothing was translated, in words: an old macOS, one language refused, or the reason the Mac gave. */
const noteWords = (t: Strings, note: string) => (note === "old_mac" ? t.translate_old_mac : note === "failed" ? t.translate_some_failed : t.translate_failed(note));
/** What a translation run or a save has to say: missing packs (once, with the way to add them), or why nothing was translated. */
function translateNote(ctx: Ctx, told: Told | null | undefined): HTMLElement | null {
  const { t, api } = ctx;
  if (!told) return null;
  if (told.missing?.length && !toldMissing) {
    toldMissing = true;
    return h("div", { class: "problem" }, h("p", {}, t.translate_missing(t.lang_list(told.missing.map(t.lang_name)))),
      h("button", { class: "button", type: "button", onclick: () => void api("POST", "translate/settings") }, t.translate_open));
  }
  if (!told.note) return null;
  return h("p", { class: "problem" }, noteWords(t, told.note));
}

/**
 * One text of the site: typed in English, with its translations in a closed fold under
 * it. Leaving the English field asks this Mac for the translations of a new English text;
 * they are marked as made by this Mac until someone changes one by hand. The server
 * translates again on save whatever is still empty.
 */
function english(ctx: Ctx, others: string[], label: string, make: () => HTMLInputElement | HTMLTextAreaElement = text, start?: Partial<Texts> | null) {
  const { t, api } = ctx;
  const en = make();
  en.lang = "en";
  en.value = start?.en ?? "";
  const rows = others.map((code) => {
    const input = make();
    input.lang = code;
    input.value = start?.[code] ?? "";
    const mark = h("span", { class: "tag", hidden: true }, t.made_here);
    let touched = false;
    input.addEventListener("input", () => { touched = true; mark.hidden = true; });
    return { code, input, mark, touched: () => touched, el: h("label", { class: "field" }, h("span", { class: "field__label" }, t.lang_name(code), " ", mark), input) };
  });
  const note = h("div", { role: "status" });
  const fold = rows.length ? h("details", { class: "fold" }, h("summary", {}, t.fold_title(t.lang_list(others.map(t.lang_name)))), h("p", { class: "muted" }, t.fold_help), note, ...rows.map((r) => r.el)) : null;
  let asked = en.value.trim();
  /** Empties the translations nobody wrote by hand, so the server makes them again. */
  const clear = () => { for (const r of rows) if (!r.touched()) { r.input.value = ""; r.mark.hidden = true; } };
  en.addEventListener("change", async () => {
    const now = en.value.trim();
    if (!now || now === asked || !rows.length) return;
    asked = now;
    note.replaceChildren(h("p", { class: "muted" }, t.translating));
    const res = await api("POST", "translate", { texts: [now] });
    // Typed on meanwhile: the newer English asks again when the field is left.
    if (en.value.trim() !== now) return note.replaceChildren();
    note.replaceChildren(...[res.status === 200 ? translateNote(ctx, res.data) : null].filter((kid): kid is HTMLElement => !!kid));
    if (res.status !== 200) return;
    for (const r of rows) {
      if (r.touched()) continue;
      // A language this Mac cannot do is emptied: the old text said what the old English said.
      const made = res.data.texts?.[r.code]?.[0];
      r.input.value = typeof made === "string" ? made : "";
      r.mark.hidden = !r.input.value;
    }
  });
  const el = h("div", { class: "field" }, field(label, en), fold);
  return { el, en, clear, value: (): Texts => ({ en: en.value.trim(), ...Object.fromEntries(rows.map((r) => [r.code, r.input.value.trim()])) }) };
}
const options = (list: [string, string][], chosen = "") => list.map(([value, label]) => h("option", { value, selected: value === chosen }, label));
const base64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});
/** A picture of the working copy, served to this screen only. */
const photoSrc = (path: string) => `/_studio/photo/${path}`;
const thumb = (photo: string | null | undefined) => (photo ? h("img", { class: "thumb", src: photoSrc(photo), alt: "", loading: "lazy" }) : h("span", { class: "thumb thumb--none" }));
const okay = (words: string) => h("p", { class: "ok" }, words);

/** A button that asks before it does: the question and a yes appear in its place. */
function askFirst(t: Strings, label: string, question: string, yes: string, run: () => Promise<void>): HTMLElement {
  const holder = h("span", { class: "ask" });
  const closed = () => holder.replaceChildren(h("button", { class: "button button--quiet", type: "button", onclick: open }, label));
  const open = () => holder.replaceChildren(h("span", { class: "ask__box", role: "group" },
    h("span", { class: "ask__question" }, question),
    h("button", { class: "button button--danger", type: "button", onclick: async () => { closed(); await run(); } }, yes),
    h("button", { class: "button button--quiet", type: "button", onclick: closed }, t.cancel),
  ));
  closed();
  return holder;
}

/**
 * The picture of a form: the one that is there now, and a file field to put a new one.
 * A new one is looked at by the Mac first (where to cut, faces, an alt text draft, the
 * day it was taken); the form sends it along with everything else when it is saved.
 */
function picker(ctx: Ctx, opts: { label: string; current?: string | null; removable?: boolean; quiet?: boolean; onLooked?: (seen: any) => void; onChange?: () => void }) {
  const { t, api } = ctx;
  let current = opts.current ?? null;
  let shot: { base64: string; focus: [number, number] | null } | null = null;
  const view = h("div", { class: "picker__view" });
  const input = h("input", { type: "file", accept: "image/*" });
  const ask = h("span", { class: "field__label" });
  const off = h("button", { class: "button button--quiet", type: "button", onclick: () => { current = null; shot = null; input.value = ""; draw(); opts.onChange?.(); } }, t.picture_off);
  const draw = (notes: Kid[] = [], fresh?: string) => {
    const src = fresh ?? (current ? photoSrc(current) : null);
    ask.textContent = src ? t.picture_replace : t.picture_put;
    off.hidden = !opts.removable || !src;
    const dot = fresh && shot?.focus ? h("span", { class: "shot-dot" }) : null;
    if (dot && shot?.focus) { dot.style.left = `${shot.focus[0] * 100}%`; dot.style.top = `${shot.focus[1] * 100}%`; }
    view.replaceChildren(...[src ? h("div", { class: "shot-wrap" }, h("img", { class: "shot", src, alt: "" }), dot) : opts.quiet ? null : h("p", { class: "muted" }, t.picture_none), ...notes].filter((kid): kid is Node | string => !!kid));
  };
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    shot = null;
    view.replaceChildren(h("p", { class: "muted" }, t.photo_looking));
    const data = await base64(file);
    const res = await api("POST", "look", { base64: data, modified: file.lastModified });
    if (res.status !== 200) { input.value = ""; draw([problem(t, res)]); return opts.onChange?.(); }
    shot = { base64: data, focus: res.data.focus };
    draw([res.data.note ? h("p", { class: "problem" }, t.photo_no_vision(res.data.note)) : null, res.data.faces ? h("p", { class: "problem" }, t.photo_faces(res.data.faces)) : null], URL.createObjectURL(file));
    opts.onLooked?.(res.data);
    opts.onChange?.();
  };
  draw();
  return {
    el: h("div", { class: "field picker" }, h("span", { class: "field__label" }, opts.label), view, h("label", { class: "field" }, ask, input), off),
    /** The new picture, or null when none was picked. */
    value: () => shot,
    /** The picture that was there and stays, or null. */
    current: () => (shot ? null : current),
    has: () => !!(shot || current),
  };
}

type Ui = {
  /** What the site has now, as the server's overview; null until it is loaded. */
  content: any;
  /** Puts a form at the top of the screen, or takes it away. */
  open: (form: HTMLElement | null) => void;
  say: (...kids: Kid[]) => void;
  reload: () => Promise<void>;
};
type Parts = { top: (HTMLButtonElement | null)[]; list: (content: any) => Kid[]; bottom?: HTMLElement; onState?: (state: StudioState) => void };
// The commit counts too: a follow that brings in the other Mac's changes moves it and may leave the list of changes as it was.
const changesOf = (state: StudioState | null) => (state ? JSON.stringify([state.head, state.changes]) : "");

/** A screen: buttons at the top, the open form under them, then what is there. */
function screen(id: string, title: (t: Strings) => string, make: (ctx: Ctx, ui: Ui) => Parts): Section {
  return {
    id, title,
    render(ctx) {
      const formAt = h("div", { class: "screen__form" });
      const said = h("div", { role: "status" });
      const list = h("div", { class: "screen__list" }, h("p", { class: "muted" }, ctx.t.loading));
      let drawn = "";
      const ui: Ui = {
        content: null,
        open(form) {
          formAt.replaceChildren(...(form ? [form] : []));
          if (!form) return;
          said.replaceChildren();
          form.scrollIntoView({ block: "start" });
          form.querySelector<HTMLElement>("input, textarea, select")?.focus({ preventScroll: true });
        },
        say: (...kids) => said.replaceChildren(...kids.filter((kid): kid is Node | string => !!kid)),
        async reload() {
          const res = await ctx.api("GET", "content");
          if (res.status !== 200) { drawn = ""; return list.replaceChildren(problem(ctx.t, res)); }
          // Drawn again only when something differs: pictures are not fetched twice for nothing.
          const now = JSON.stringify(res.data);
          ui.content = res.data;
          for (const button of parts.top) if (button) button.disabled = false;
          if (now === drawn) return;
          drawn = now;
          list.replaceChildren(...parts.list(res.data).filter((kid): kid is Node | string => !!kid));
        },
      };
      const parts = make(ctx, ui);
      for (const button of parts.top) if (button) button.disabled = true;
      // A discard, a restore, a hand edit or a follow changes the files under the list: read them again.
      // Only the list is drawn again. An open form sits in `formAt` and keeps what was typed.
      let live = changesOf(ctx.state());
      ctx.onState((state) => {
        const now = changesOf(state);
        if (now !== live) void ui.reload();
        live = now;
        parts.onState?.(state);
      });
      void ui.reload();
      return h("div", { class: "screen" }, h("div", { class: "screen__top" }, ...parts.top), formAt, said, list, parts.bottom);
    },
  };
}

/** A form in a card: its fields, Save and Cancel. A refusal or a fault is said inside the form; a save closes it and reads the list again. */
function card(ctx: Ctx, ui: Ui, o: { title?: string; kids: Kid[]; submit: () => Promise<Res | null>; done: string; more?: Kid[]; save?: HTMLButtonElement; plain?: boolean }): HTMLFormElement {
  const { t } = ctx;
  const wrong = h("div", { role: "alert" });
  const save = o.save ?? h("button", { class: "button button--primary", type: "submit" }, t.save);
  return h("form", { class: o.plain ? "form" : "card card--form", onsubmit: async (event: Event) => {
    event.preventDefault();
    save.disabled = true;
    wrong.replaceChildren();
    // A form that breaks says so and can be sent again: a save never ends in silence.
    let res: Res | null;
    try { res = await o.submit(); } catch (error) { res = { status: 0, data: { error: error instanceof Error ? error.message : String(error) } }; }
    save.disabled = false;
    if (!res) return;
    if (res.status !== 200) return wrong.replaceChildren(problem(t, res));
    ui.open(null);
    ui.say(okay(o.done), translateNote(ctx, res.data.translated));
    await ui.reload();
  } }, o.title ? h("h2", { class: "card__title" }, o.title) : null, ...o.kids, wrong,
    h("div", { class: "form__actions" }, save, h("button", { class: "button button--quiet", type: "button", onclick: () => ui.open(null) }, t.cancel), ...(o.more ?? [])));
}

const photos = screen("photos", (t) => t.sec_photos, (ctx, ui) => {
  const { t, api } = ctx;
  const loc = (v: Partial<Texts> | null | undefined) => v?.en || "";
  const others = (): string[] => (ui.content?.languages ?? []).filter((l: string) => l !== "en");
  const NEW = "+";
  /** The album of a photo: one of those there, none, or a new one named right here. */
  const albumChoice = (chosen: string | null) => {
    const select = h("select", {}, ...options([["", t.photo_no_album], ...ui.content.albums.map((a: any): [string, string] => [a.slug, loc(a.title)]), [NEW, t.album_choose_new]], chosen ?? ""));
    const title = english(ctx, others(), t.album_title);
    title.el.hidden = true;
    select.onchange = () => { title.el.hidden = select.value !== NEW; };
    return { kids: [field(t.photo_album, select), title.el], value: () => (select.value === NEW ? { newAlbum: title.value() } : { album: select.value }) };
  };
  const feedSwitch = (on: boolean) => {
    const box = h("input", { type: "checkbox", checked: on });
    return { box, el: h("label", { class: "row__check" }, box, t.photo_feed) };
  };

  const addForm = () => {
    const caption = english(ctx, others(), t.photo_caption), alt = english(ctx, others(), t.photo_alt, area);
    const date = h("input", { type: "date" });
    const dateFrom = h("span", { class: "muted" });
    const album = albumChoice(null);
    const feed = feedSwitch(true);
    const save = h("button", { class: "button button--primary", type: "submit", disabled: true }, t.save);
    const rest = h("div", { class: "form", hidden: true }, field(t.photo_date_label, date, dateFrom), caption.el, alt.el, h("p", { class: "muted" }, t.photo_alt_draft), ...album.kids, feed.el);
    const picture = picker(ctx, { label: t.photo_pick, quiet: true, onLooked(seen) {
      date.value = seen.date;
      dateFrom.textContent = t[`photo_date_from_${seen.date_from as "picture" | "file" | "today"}`];
      if (!alt.en.value) alt.en.value = seen.draft.en;
    }, onChange() {
      rest.hidden = save.disabled = !picture.value();
    } });
    return card(ctx, ui, { title: t.photo_add, kids: [h("p", { class: "muted" }, t.photo_help), picture.el, rest], save, done: t.photo_added, submit: async () => {
      const shot = picture.value();
      return shot ? api("POST", "photo", { ...shot, date: date.value, caption: caption.value(), alt: alt.value(), ...album.value(), feed: feed.box.checked }) : null;
    } });
  };

  const albumForm = () => {
    const title = english(ctx, others(), t.album_title);
    return card(ctx, ui, { title: t.album_new, kids: [title.el], done: t.album_added, submit: () => api("POST", "album", { title: title.value() }) });
  };

  const editForm = (m: any) => {
    const caption = english(ctx, others(), t.photo_caption, text, m.caption), alt = english(ctx, others(), t.photo_alt, area, m.alt);
    const album = albumChoice(m.album);
    const feed = feedSwitch(m.feed);
    const remove = askFirst(t, t.remove, t.photo_remove_sure, t.remove_yes, async () => {
      const res = await api("DELETE", "photo", { id: m.id });
      if (res.status !== 200) return ui.say(problem(t, res));
      ui.open(null);
      ui.say(okay(t.photo_removed));
      await ui.reload();
    });
    return card(ctx, ui, {
      title: t.photo_edit_title, done: t.photo_saved, more: [remove],
      kids: [m.photo ? h("img", { class: "shot", src: photoSrc(m.photo), alt: "" }) : null, h("p", { class: "muted" }, t.photo_date_is(dayWords(m.date, t))), caption.el, alt.el, ...album.kids, feed.el],
      submit: () => api("PUT", "photo", { id: m.id, caption: caption.value(), alt: alt.value(), ...album.value(), feed: feed.box.checked }),
    });
  };

  const tile = (m: any) => h("button", { class: "tile", type: "button", "aria-label": t.photo_open(loc(m.caption)), onclick: () => ui.open(editForm(m)) },
    m.photo ? h("img", { class: "tile__img", src: photoSrc(m.photo), alt: "", loading: "lazy" }) : null,
    h("span", { class: "tile__caption" }, loc(m.caption)),
    h("span", { class: "muted" }, dayShort(m.date, t)),
    m.feed ? null : h("span", { class: "tag" }, t.photo_not_on_home),
  );
  const renameForm = (album: any) => {
    const title = english(ctx, others(), t.album_title, text, album.title);
    return card(ctx, ui, { title: t.album_rename_title, kids: [title.el], done: t.album_renamed, submit: () => api("PUT", "album", { slug: album.slug, title: title.value() }) });
  };
  const group = (title: string, list: any[], album?: any) => h("section", { class: "group" },
    h("h3", { class: "group__title" }, title, h("span", { class: "muted" }, t.photos_count(list.length)), album ? h("button", { class: "button button--quiet", type: "button", onclick: () => ui.open(renameForm(album)) }, t.album_rename) : null),
    list.length ? h("div", { class: "tiles" }, ...list.map(tile)) : h("p", { class: "muted" }, t.album_empty),
  );

  return {
    top: [
      h("button", { class: "button button--primary", type: "button", onclick: () => ui.open(addForm()) }, t.photo_add),
      h("button", { class: "button", type: "button", onclick: () => ui.open(albumForm()) }, t.album_new),
    ],
    list: (content) => {
      const known = new Set<string>(content.albums.map((a: any) => a.slug));
      const loose = content.moments.filter((m: any) => !m.album || !known.has(m.album));
      return [
        h("p", { class: "muted" }, `${t.photos_help} ${t.texts_hint}`),
        ...content.albums.map((a: any) => group(loc(a.title), content.moments.filter((m: any) => m.album === a.slug), a)),
        loose.length || !content.albums.length ? group(t.photos_no_album, loose) : null,
      ];
    },
  };
});

/** The mark on a text Claude drafted for a person to check; it goes when the form is saved. */
const draftTag = (t: Strings) => h("span", { class: "tag" }, t.draft_mark);
/** Puts the draft mark next to a field's label. */
const markDraft = (t: Strings, el: HTMLElement, on: boolean) => { if (on) el.querySelector(".field__label")?.append(" ", draftTag(t)); return el; };

const menu = screen("menu", (t) => t.sec_menu, (ctx, ui) => {
  const { t, api } = ctx;
  const loc = (v: Partial<Texts> | null | undefined) => v?.en || "";
  const others = (): string[] => (ui.content?.languages ?? []).filter((l: string) => l !== "en");
  const today = () => zonedDay(new Date());
  const stateOf = (s: any) => (today() < s.start ? t.season_upcoming : today() > s.end ? t.season_past : t.season_now);

  const seasonForm = (s: any | null) => {
    const name = english(ctx, others(), t.season_name, text, s?.name);
    const start = h("input", { type: "date", value: s?.start ?? "" });
    const end = h("input", { type: "date", value: s?.end ?? "" });
    const about = english(ctx, others(), t.season_description, area, s?.description);
    markDraft(t, about.el, !!s?.draft?.includes("description"));
    return card(ctx, ui, {
      title: s ? t.season_edit_title(loc(s.name)) : t.season_add, done: t.season_saved,
      kids: [name.el, h("div", { class: "field__pair" }, field(t.season_start, start), field(t.season_end, end)), about.el],
      submit: () => api("POST", "season", { ...(s ? { was: s.slug } : {}), season: { name: name.value(), start: start.value, end: end.value, description: about.value() } }),
    });
  };

  /** One ingredient row: amount, measure, what it is (English; the Mac translates it on save). */
  const ingredientRow = (x: any | null, rows: HTMLElement) => {
    const amount = h("input", { type: "number", min: "0", step: "0.25", class: "amount", "aria-label": t.drink_amount, value: x?.amount == null ? "" : String(x.amount) });
    const unit = h("select", { "aria-label": t.drink_unit }, ...options([["", t.drink_unit_none], ...UNITS.map((u): [string, string] => [u, u])], x?.unit ?? ""));
    const item = text({ "aria-label": t.drink_item, value: loc(x?.item) });
    const row = h("li", { class: "recipe-row" }, amount, unit, item,
      h("button", { class: "button button--quiet", type: "button", "aria-label": t.drink_row_remove, title: t.drink_row_remove, onclick: () => row.remove() }, "×"));
    reads(row, () => ({ amount: amount.value === "" ? null : Number(amount.value), unit: unit.value || null, item: { en: item.value.trim() } }));
    rows.append(row);
    return row;
  };

  /**
   * The pictures of a drink, in order: those it has, and new ones looked at by this Mac.
   * Each has its alt text; the first is the one on the menu card.
   */
  const pictureList = (start: any[]) => {
    const list = h("ol", { class: "pictures" });
    const add = (p: { photo?: string; shot?: any; src: string; alt?: any; draft?: string }) => {
      const alt = english(ctx, others(), t.photo_alt, area, p.alt ?? (p.draft ? { en: p.draft } : null));
      const row = h("li", { class: "pictures__row" },
        h("img", { class: "thumb", src: p.src, alt: "" }),
        h("div", { class: "pictures__main" }, alt.el,
          h("div", { class: "form__actions" },
            h("button", { class: "button button--quiet", type: "button", onclick: () => { const before = row.previousElementSibling; if (before) list.insertBefore(row, before); } }, t.drink_picture_up),
            h("button", { class: "button button--quiet", type: "button", onclick: () => { const after = row.nextElementSibling; if (after) list.insertBefore(after, row); } }, t.drink_picture_down),
            h("button", { class: "button button--quiet", type: "button", onclick: () => row.remove() }, t.drink_picture_remove))));
      reads(row, () => ({ ...(p.shot ? { picture: p.shot } : { photo: p.photo }), alt: alt.value() }));
      list.append(row);
    };
    for (const p of start) add({ photo: p.photo, src: photoSrc(p.photo), alt: p.alt });
    // A new picture: this Mac looks at it first (cut and alt text draft); it is written on save.
    const input = h("input", { type: "file", accept: "image/*" });
    const note = h("div", { role: "status" });
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      note.replaceChildren(h("p", { class: "muted" }, t.photo_looking));
      const data = await base64(file);
      const res = await api("POST", "look", { base64: data, modified: file.lastModified });
      input.value = "";
      if (res.status !== 200) return note.replaceChildren(problem(t, res));
      note.replaceChildren(...[res.data.note ? h("p", { class: "problem" }, t.photo_no_vision(res.data.note)) : null, res.data.faces ? h("p", { class: "problem" }, t.photo_faces(res.data.faces)) : null].filter((kid): kid is HTMLParagraphElement => !!kid));
      add({ shot: { base64: data, focus: res.data.focus }, src: URL.createObjectURL(file), draft: res.data.draft?.en ?? "" });
    };
    return {
      el: h("div", { class: "field" }, h("span", { class: "field__label" }, t.drink_pictures), h("p", { class: "muted" }, t.drink_pictures_help), list, note,
        h("label", { class: "field" }, h("span", { class: "field__label" }, t.drink_picture_add), input)),
      value: () => readRows(list),
    };
  };

  const drinkForm = (d: any | null) => {
    const seasons: any[] = ui.content.menu.seasons;
    const name = text({ value: d?.name ?? "" });
    const price = h("input", { type: "number", min: "0", step: "0.5", value: d ? String(d.price_chf) : "" });
    const line = english(ctx, others(), t.drink_text, text, d?.text);
    const experience = english(ctx, others(), t.drink_experience, area, d?.experience);
    markDraft(t, experience.el, !!d?.draft?.includes("experience"));
    const rows = h("ul", { class: "recipe-rows" });
    for (const x of d?.ingredients ?? []) ingredientRow(x, rows);
    const method = h("textarea", { rows: 4 });
    method.value = (d?.method ?? []).map((s: any) => loc(s)).join("\n");
    const pictures = pictureList(d?.pictures ?? []);
    const boxes = seasons.map((s) => ({ slug: s.slug, box: h("input", { type: "checkbox", checked: d ? s.drinks.includes(d.slug) : seasons.length === 1 }) }));
    return card(ctx, ui, {
      title: d ? t.drink_edit_title(d.name) : t.drink_add, done: t.drink_saved,
      kids: [
        field(t.drink_name, name), field(t.drink_price, price), line.el, experience.el,
        h("div", { class: "field" }, h("span", { class: "field__label" }, t.drink_ingredients), h("p", { class: "muted" }, t.drink_ingredients_help), rows,
          h("div", { class: "form__actions" }, h("button", { class: "button", type: "button", onclick: () => ingredientRow(null, rows).querySelector("input")?.focus() }, t.drink_row_add))),
        field(t.drink_method, h("span", { class: "muted" }, t.drink_method_help), method),
        pictures.el,
        h("fieldset", { class: "field" }, h("legend", { class: "field__label" }, t.drink_seasons),
          ...(boxes.length ? boxes.map((b, i) => h("label", { class: "row__check" }, b.box, `${loc(seasons[i].name)} (${t.season_dates(dayShort(seasons[i].start, t), dayShort(seasons[i].end, t))})`)) : [h("p", { class: "muted" }, t.drink_seasons_none)])),
      ],
      submit: () => {
        const ingredients = readRows(rows).filter((x: any) => x.item.en || x.amount != null || x.unit);
        const steps = method.value.split("\n").map((s) => s.trim()).filter(Boolean).map((en) => ({ en }));
        const drink = { name: name.value, price_chf: price.value === "" ? null : Number(price.value), text: line.value(), experience: experience.value(), ingredients, method: steps };
        return api("POST", "drink", { ...(d ? { was: d.slug } : {}), drink, pictures: pictures.value(), seasons: boxes.filter((b) => b.box.checked).map((b) => b.slug) });
      },
    });
  };

  const drinkRow = (d: any) => h("li", { class: "row item" },
    thumb(d.pictures[0]?.photo),
    h("span", { class: "row__main" }, h("strong", {}, d.name), h("span", { class: "muted" }, loc(d.text)), d.draft.length ? draftTag(t) : null),
    h("span", { class: "item__price" }, t.price(d.price_chf)),
    h("span", { class: "item__actions" },
      h("button", { class: "button", type: "button", onclick: () => ui.open(drinkForm(d)) }, t.edit),
      askFirst(t, t.remove, t.drink_remove_sure(d.name), t.remove_yes, async () => {
        const res = await api("DELETE", "drink", { slug: d.slug });
        ui.say(res.status === 200 ? okay(t.drink_removed) : problem(t, res));
        await ui.reload();
      }),
    ),
  );

  return {
    top: [
      h("button", { class: "button button--primary", type: "button", onclick: () => ui.open(drinkForm(null)) }, t.drink_add),
      h("button", { class: "button", type: "button", onclick: () => ui.open(seasonForm(null)) }, t.season_add),
    ],
    list: (content) => {
      const m = content.menu;
      const bySlug = new Map<string, any>(m.drinks.map((d: any) => [d.slug, d]));
      const loose = m.drinks.filter((d: any) => !m.seasons.some((s: any) => s.drinks.includes(d.slug)));
      const drafts = m.drinks.some((d: any) => d.draft.length) || m.seasons.some((s: any) => s.draft.length);
      return [
        m.error ? h("p", { class: "problem" }, t.menu_broken(m.error)) : null,
        h("p", { class: "muted" }, `${t.menu_help} ${t.texts_hint}`),
        drafts ? h("p", { class: "muted" }, t.draft_help) : null,
        ...[...m.seasons].sort((a: any, b: any) => b.start.localeCompare(a.start)).map((s: any) => h("section", { class: "group" },
          h("h3", { class: "group__title" }, loc(s.name),
            h("span", { class: "muted" }, t.season_dates(dayShort(s.start, t), dayShort(s.end, t))),
            h("span", { class: "tag" }, stateOf(s)),
            s.draft.length ? draftTag(t) : null,
            h("button", { class: "button button--quiet", type: "button", onclick: () => ui.open(seasonForm(s)) }, t.season_edit),
            s.drinks.length ? null : askFirst(t, t.remove, t.season_remove_sure(loc(s.name)), t.remove_yes, async () => {
              const res = await api("DELETE", "season", { slug: s.slug });
              ui.say(res.status === 200 ? okay(t.season_removed) : problem(t, res));
              await ui.reload();
            })),
          s.description ? h("p", { class: "muted" }, loc(s.description)) : null,
          s.drinks.length ? h("ul", { class: "rows" }, ...s.drinks.map((slug: string) => bySlug.get(slug)).filter(Boolean).map(drinkRow)) : h("p", { class: "muted" }, t.season_empty),
        )),
        loose.length ? h("section", { class: "group" }, h("h3", { class: "group__title" }, t.menu_loose), h("ul", { class: "rows" }, ...loose.map(drinkRow))) : null,
      ];
    },
  };
});

const events = screen("events", (t) => t.sec_events, (ctx, ui) => {
  const { t, api } = ctx;
  const kinds = (): [string, string][] => [["other", t.event_kind_other], ["music", t.event_kind_music], ["comedy", t.event_kind_comedy]];
  const maybe = (label: string) => `${label} (${t.optional})`;

  /** The form of one event: empty to add by hand, filled in to edit. */
  const eventForm = (was: { path: string; fields: any } | null, plain = false) => {
    const f = was?.fields ?? {};
    const title = text({ value: f.title ?? "" });
    const short = text({ value: f.name ?? "" });
    const when = h("select", {}, ...options([["day", t.event_when_day], ["dates", t.event_when_dates], ["weekly", t.event_when_weekly]], f.every ? "weekly" : f.dates ? "dates" : "day"));
    const day = h("input", { type: "date", value: f.every ? "" : f.date ?? "" });
    const days = area();
    days.value = (f.dates ?? []).join("\n");
    const weekday = h("select", {}, ...options(WEEK.map((d): [string, string] => [d, t[`day_${d}`]]), f.every ?? ""));
    const until = h("input", { type: "date", value: f.until ?? "" });
    const from = text({ class: "time", maxLength: 5, placeholder: "--:--", value: f.from ?? "" });
    const to = text({ class: "time", maxLength: 5, placeholder: "--:--", value: f.to ?? "" });
    const words = english(ctx, (ui.content?.languages ?? []).filter((l: string) => l !== "en"), maybe(t.event_text), area, f.text);
    const link = h("input", { type: "url", placeholder: "https://", value: f.ticket_url ?? "" });
    const price = h("input", { type: "number", min: "0", step: "0.5", value: f.price_chf == null ? "" : String(f.price_chf) });
    const kind = h("select", {}, ...options(kinds(), f.category ?? "other"));
    const picture = picker(ctx, { label: maybe(t.event_picture), current: f.image, removable: true });
    const fDay = field(t.event_day, day), fDays = field(t.event_days, days), fWeekday = field(t.event_weekday, weekday), fUntil = field(maybe(t.event_until), until);
    const sync = () => { fDay.hidden = when.value !== "day"; fDays.hidden = when.value !== "dates"; fWeekday.hidden = fUntil.hidden = when.value !== "weekly"; };
    when.onchange = sync;
    sync();
    // An import knows its exact times; they are shown in words and kept as they are.
    const whenKids: Kid[] = f.start
      ? [h("div", { class: "field" }, h("span", { class: "field__label" }, t.event_when), h("p", {}, whenWords(f, t).line), h("p", { class: "muted" }, t.event_exact))]
      : [field(t.event_when, when), fDay, fDays, fWeekday, fUntil, h("div", { class: "field__pair" }, field(maybe(t.event_from), from), field(maybe(t.event_to), to))];
    const whenValue = () => {
      if (f.start) return { start: f.start, end: f.end };
      const times = { ...(from.value.trim() ? { from: from.value.trim() } : {}), ...(to.value.trim() ? { to: to.value.trim() } : {}) };
      if (when.value === "day") return { date: day.value, ...times };
      if (when.value === "dates") return { dates: days.value.split(/[\s,]+/).filter(Boolean), ...times };
      // A weekly evening that starts on a later day keeps that day.
      return { every: weekday.value, ...(f.every && f.date ? { date: f.date } : {}), ...(until.value ? { until: until.value } : {}), ...times };
    };
    return card(ctx, ui, {
      plain, title: was ? t.event_edit_title(f.title ?? "") : undefined, done: was ? t.event_saved : t.event_added,
      kids: [field(t.event_title, title), ...whenKids, words.el, field(maybe(t.event_link), link, h("span", { class: "muted" }, t.event_link_help)), field(maybe(t.event_price), price), field(t.event_kind, kind), picture.el,
        field(maybe(t.event_name), short, h("span", { class: "muted" }, t.event_name_help))],
      submit: () => {
        const said = words.value(), shot = picture.value(), kept = picture.current();
        const event = { title: title.value, ...(short.value.trim() ? { name: short.value.trim() } : {}), ...whenValue(), ...(said.en ? { text: said } : {}), ticket_url: link.value.trim(), price_chf: price.value === "" ? null : Number(price.value), ...(kept ? { image: kept } : {}), category: kind.value };
        return api(was ? "PUT" : "POST", "event", { ...(was ? { path: was.path } : {}), event, ...(shot ? { picture: shot } : {}) });
      },
    });
  };

  /** Dates from Eventfrog: a pasted address, or the bar's own list with the key. */
  const fromEventfrog = () => {
    const address = h("input", { type: "url", placeholder: "https://eventfrog.ch/…", "aria-label": t.ef_address });
    const found = h("div", { class: "form" });
    const kind = h("select", {}, ...options(kinds()));
    const show = (res: Res) => {
      if (res.status !== 200) return found.replaceChildren(problem(t, res));
      const now = Date.now();
      const list: any[] = res.data.events.filter((e: any) => new Date(e.end).getTime() > now);
      const boxes = list.map(() => h("input", { type: "checkbox", checked: true }));
      found.replaceChildren(
        h("p", { class: "muted" }, t.ef_found(list.length)),
        h("ul", { class: "rows" }, ...list.map((e, i) => h("li", { class: "row" }, h("label", { class: "row__check" }, boxes[i], h("span", { class: "row__main" }, h("strong", {}, e.title), h("span", { class: "muted" }, whenWords({ start: e.start, end: e.end }, t).line)))))),
        field(t.event_kind, kind),
        h("div", { class: "form__actions" }, h("button", { class: "button button--primary", type: "button", onclick: async () => {
          const res2 = await api("POST", "eventfrog/add", { events: list.filter((_, i) => boxes[i]!.checked), category: kind.value });
          if (res2.status !== 200) return found.replaceChildren(problem(t, res2));
          ui.open(null);
          ui.say(okay(t.ef_added(res2.data.added, res2.data.skipped)), translateNote(ctx, res2.data.translated));
          await ui.reload();
        } }, t.ef_add), h("button", { class: "button button--quiet", type: "button", onclick: () => ui.open(null) }, t.cancel)),
      );
    };
    return h("form", { class: "form", onsubmit: async (event: Event) => {
      event.preventDefault();
      found.replaceChildren(h("p", { class: "muted" }, t.ef_reading));
      show(await api("POST", "eventfrog/page", { address: address.value }));
    } }, h("p", { class: "muted" }, t.ef_help),
      h("div", { class: "card__row" }, address, h("button", { class: "button", type: "submit" }, t.ef_read)),
      h("div", { class: "form__actions" }, h("button", { class: "button button--quiet", type: "button", onclick: async () => {
        found.replaceChildren(h("p", { class: "muted" }, t.ef_reading));
        show(await api("GET", "eventfrog/list"));
      } }, t.ef_ours), h("button", { class: "button button--quiet", type: "button", onclick: () => ui.open(null) }, t.cancel)),
      found);
  };

  /** "Add an event": one card, two ways in. */
  const addForm = () => {
    const body = h("div", {});
    const ways: [HTMLButtonElement, () => HTMLElement][] = [
      [h("button", { class: "switch__way", type: "button" }, t.event_way_hand), () => eventForm(null, true)],
      [h("button", { class: "switch__way", type: "button" }, t.event_way_eventfrog), fromEventfrog],
    ];
    const pick = (at: number) => {
      ways.forEach(([button], i) => button.setAttribute("aria-pressed", String(i === at)));
      body.replaceChildren(ways[at]![1]());
    };
    ways.forEach(([button], i) => button.addEventListener("click", () => pick(i)));
    pick(0);
    return h("div", { class: "card card--form" }, h("h2", { class: "card__title" }, t.event_add), h("div", { class: "switch", role: "group", "aria-label": t.event_way }, ...ways.map(([button]) => button)), body);
  };

  // The calendar: what the preview's own events.json holds, so it is what the site will show.
  const calendar = h("section", { class: "cal" });
  let calendarDrawn = "";
  const dayCell = (d: CalendarDay, code: (typeof WEEK)[number]) => h("div", { class: ["cal__day", !d.inMonth && "cal__day--out", d.past && "cal__day--past", d.today && "cal__day--today", !d.events.length && "cal__day--empty"].filter(Boolean).join(" ") },
    d.inMonth ? h("span", { class: "cal__num" }, h("span", { class: "cal__dow" }, t.day_short(code)), String(d.number)) : null,
    ...d.events.map((e) => {
      const label = [e.time ? h("span", { class: "cal__time" }, e.time) : null, e.name];
      if (!e.file) return h("span", { class: "cal__event" }, ...label);
      return h("button", { class: "cal__event cal__event--mine", type: "button", title: t.cal_open(e.name), onclick: () => {
        const mine = ui.content?.events.find((x: any) => x.path === `site/events/${e.file}.md`);
        if (mine) ui.open(eventForm(mine));
      } }, ...label);
    }),
  );
  const month = (m: CalendarMonth) => h("div", { class: "cal__month" },
    h("h4", { class: "cal__name" }, t.month_title(t.month(m.month), m.year)),
    h("div", { class: "cal__grid" }, ...WEEK.map((d) => h("span", { class: "cal__head" }, t.day_short(d))), ...m.weeks.flat().map((d, i) => dayCell(d, WEEK[i % 7]!))),
  );
  const drawCalendar = async () => {
    const res = await api("GET", "calendar");
    if (res.status !== 200) return;
    const now = JSON.stringify(res.data);
    if (now === calendarDrawn) return;
    calendarDrawn = now;
    const months: CalendarMonth[] = res.data.months;
    calendar.replaceChildren(h("h3", { class: "group__title" }, t.cal_title), h("p", { class: "muted" }, !res.data.built ? t.cal_waiting : months.length ? t.cal_help : t.cal_empty), ...months.map(month));
  };
  void drawCalendar();

  return {
    top: [h("button", { class: "button button--primary", type: "button", onclick: () => ui.open(addForm()) }, t.event_add)],
    list: (content) => [
      h("p", { class: "muted" }, `${t.events_help} ${t.texts_hint}`),
      h("section", { class: "group" },
        h("h3", { class: "group__title" }, t.events_yours),
        content.events.length ? h("ul", { class: "rows" }, ...content.events.map((e: any) => {
          const when = whenWords(e.fields, t);
          return h("li", { class: "row item" },
            thumb(e.fields.image),
            h("span", { class: "row__main" },
              h("strong", {}, e.title),
              h("span", {}, when.line),
              when.days.length ? h("ul", { class: "days" }, ...when.days.map((d) => h("li", {}, d))) : null,
              e.source === "eventfrog" ? h("span", { class: "tag" }, t.event_from_eventfrog) : null,
            ),
            h("span", { class: "item__actions" },
              h("button", { class: "button", type: "button", onclick: () => ui.open(eventForm(e)) }, t.edit),
              askFirst(t, t.remove, t.event_remove_sure(e.title), t.remove_yes, async () => {
                const res = await api("DELETE", "event", { path: e.path });
                ui.say(res.status === 200 ? okay(t.event_removed) : problem(t, res));
                await ui.reload();
              }),
            ),
          );
        })) : h("p", { class: "muted" }, t.none_yet),
      ),
    ],
    bottom: calendar,
    // Every build may change what is coming up; the calendar is drawn again only when it differs.
    onState: () => void drawCalendar(),
  };
});

/** What the Studio uses on this Mac, as a block of the settings screen. */
export function toolsBlock(ctx: Ctx): HTMLElement {
  const { t } = ctx;
  const why = (key: string) => (t as unknown as Record<string, string>)[key] ?? "";
  const holder = h("div", { class: "form" }, h("p", { class: "muted" }, t.loading));
  void ctx.api("GET", "content").then((res) => {
    if (res.status !== 200) return holder.replaceChildren(problem(t, res));
    holder.replaceChildren(...res.data.tools.map((tool: any) => h("div", { class: "card" },
      h("h3", { class: "card__title" }, h("code", {}, tool.name), h("span", { class: "pill", "data-status": tool.found ? "ok" : "none" }, tool.found ? t.tools_found : t.tools_missing), tool.needed && !tool.found ? h("span", { class: "pill" }, t.tools_needed) : null),
      h("p", { class: "muted" }, why(tool.why)),
      tool.found ? null : h("code", { class: "install" }, tool.install),
    )));
  });
  return h("section", { class: "form" }, h("h2", {}, t.sec_tools), h("p", { class: "muted" }, t.tools_help), holder, translationCard(ctx));
}

/** Which languages this Mac can translate into, with the way to add a missing one. */
function translationCard(ctx: Ctx): HTMLElement {
  const { t, api } = ctx;
  const body = h("div", {}, h("p", { class: "muted" }, t.tools_translate_checking));
  void api("GET", "translate/status").then((res) => {
    if (res.status !== 200) return body.replaceChildren(problem(t, res));
    const names = (list: string[]) => t.lang_list(list.map(t.lang_name));
    const ready: string[] = res.data.ready ?? [], missing: string[] = res.data.missing ?? [];
    body.replaceChildren(...[
      ready.length ? h("p", { class: "ok" }, t.tools_translate_ready(names(ready))) : null,
      missing.length ? h("p", { class: "problem" }, t.translate_missing(names(missing))) : null,
      missing.length ? h("button", { class: "button", type: "button", onclick: () => void api("POST", "translate/settings") }, t.translate_open) : null,
      res.data.note ? h("p", { class: "problem" }, noteWords(t, String(res.data.note))) : null,
    ].filter((kid): kid is HTMLParagraphElement | HTMLButtonElement => !!kid));
  });
  return h("div", { class: "card" }, h("h3", { class: "card__title" }, t.tools_translate), h("p", { class: "muted" }, t.tools_translate_help), body);
}

export const CONTENT_SECTIONS: Section[] = [photos, menu, events];
