# Content from the command line

The bar changes the site in ROBIN's Studio. This page is for a developer who wants to do the same things without it: add a photo, bring in a batch, make an album, write an event. Everything here ends in ordinary files under `site/`, which go live through a pull request like any other change ([publishing-workflow.md](publishing-workflow.md)). The table "Adding things" in [`CLAUDE.md`](../CLAUDE.md) lists every kind of addition in one line each.

## Add a photo

```
bun scripts/add-photo.ts ~/Desktop/photo.jpg --date 2026-11-20 --slug friday-crowd \
  --caption-en "…" --caption-de "…" --alt-en "…" --alt-de "…"
```

The script asks for English and German and writes no French or Italian; the site shows English where a language is missing, and the Studio fills in all three by itself. The copy that lands in `site/moments/` is resized and has all metadata removed. This repository is public and its history is permanent: add a photo of a person only when it may be published.

Add `--album <slug>` to put it in a gallery album (the slugs are in `site/data/albums.yml`) and `--gallery-only` to keep it out of the home feed.

## Add a batch of photos from the bar's group

Optional, and only on Harry's Mac: this needs the WhatsApp explorer, a private tool that is not part of this repository, running there on `127.0.0.1:4747` (`bun start` in its folder). Everyone else adds photos in the Studio or with `add-photo.ts`.

```
bun scripts/review-photos.ts --chat <id>        # the id is only needed the first time
open inbox/review.html                          # tick, pick albums, "Save selection"
bun scripts/import-selection.ts ~/Downloads/robins-selection.json --dry-run
bun scripts/import-selection.ts ~/Downloads/robins-selection.json
```

The import writes one moment per photo with `TODO` wherever a caption or alt text is missing. Replace every `TODO` (English is needed; German, French and Italian may be left out), then run `bun run check`; the tests fail while one is left. `--days 30` changes how far back the review page looks (default 90).

Everything under `inbox/` stays on the Mac: the review page, the chat id and the list of what was imported.

## Albums

`site/data/albums.yml` lists the gallery albums: a slug, a title in English and any of German, French and Italian, and optionally `cover: <moment id>` for the photo shown first. A moment joins an album with `album: <slug>` in its front matter. `feed: false` keeps a moment in the gallery and out of the home feed.

## Events, drinks, hours

| Thing | File | Format |
|---|---|---|
| An event | `site/events/<name>.md` | [`site/events/README.md`](../site/events/README.md) |
| A change to an imported comedy show | `site/data/event-overrides.yml` | Comments in the file |
| A drink or a season | `site/data/menu.yml` | The rows "A drink on the menu" and "A season of the menu" in `CLAUDE.md`; the rules are in `src/menu.ts` |
| Opening hours | `site/data/hours.yml` | Comments in the file |
| Where a photo is cut | `site/data/focus.yml` | `"photos/<name>.jpg": [across, down]`, both from 0 to 1 |

Run `bun run check` after any of them: the build and the tests refuse a wrong file with a plain message.

## The old phone editor (retired)

Until 21 Nov 2026 `/edit/` held a phone editor. It is gone: the bar changes the site with ROBIN's Studio on a Mac (below). `/edit/` is now one short page that speaks English and German, with a link to the Studio's install page, and `/edit/sw.js` is a service worker that clears the old editor's caches and unregisters itself, so a phone that installed the editor as an app stops running it (`src/retired-editor-sw.js`, `site/templates/layouts/moved.liquid`).
