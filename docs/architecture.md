# Architecture: how the site and the Studio work

For a developer who is new to this repository. It says what the parts are, how they fit, and where a change of each kind is made. The step by step path of a content change from the bar's Mac to the live site is in [publishing-workflow.md](publishing-workflow.md). The rules that tests and reviews enforce are in [`CLAUDE.md`](../CLAUDE.md); the reasons behind choices are in [`decisions/`](decisions/).

## The whole thing in one picture

One public repository holds three things: the content of the site (`site/`), the generator that turns it into pages (`src/`), and ROBIN's Studio (`src/studio/`, `app/`), the Mac app the bar uses to change the content. There is no server and no database. The live site is static files on GitHub Pages.

```mermaid
flowchart LR
  subgraph repo["Repository, branch main"]
    site["site/<br/>content, photos, data, templates"]
    src["src/<br/>generator"]
    studio["src/studio/ and app/<br/>ROBIN's Studio"]
  end
  subgraph mac["A Mac at the bar"]
    clone["Clone of the repository<br/>kept on main"]
    app["ROBIN's Studio<br/>local server and window"]
    clone <--> app
  end
  subgraph gh["GitHub"]
    pr["Pull request<br/>edit/... branch"]
    ci["Actions<br/>preview.yml, deploy.yml"]
    pages["gh-pages branch<br/>GitHub Pages"]
  end
  feed["Comedy feed<br/>events.json"]
  app -- "Publish" --> pr
  pr -- "build check, squash merge" --> repo
  repo -- "push to main" --> ci
  feed -- "read at build time" --> ci
  ci --> pages
  repo -- "fetch at start and every 3 min" --> clone
  pages --> visitor["Visitor"]
```

Three facts explain most of the design:

1. **The Studio's code lives in the same repository as the site.** A Studio on a Mac is a git clone. "A newer version of the Studio" is a newer `main`. So a merge that touches `src/studio/`, `app/` or `package.json` is a release to the bar's Macs.
2. **The preview is the real build.** The Studio runs `src/build.ts` on the files in its folder. There is no second renderer to keep in step.
3. **Content and code are told apart by path.** `inEditScope` in [`src/scope.ts`](../src/scope.ts) lists the files a content change may touch. The Studio's writes, its Publish, its history, its follow step and a CI check all use that one function.

## What is in the repository

| Path | What | Who changes it |
|---|---|---|
| `site/content/<lang>/` | Pages: Markdown with front matter, in `en`, `de`, `fr`, `it` | Developer (the Studio may, through its raw file route) |
| `site/moments/` | Every published photo: one `.jpg` and one `.md` | Studio, scripts |
| `site/photos/` | Photos used by sections, drinks and events | Studio, `scripts/add-photo.ts --plain` |
| `site/events/` | Events written by hand | Studio, by hand |
| `site/data/*.yml` | Venue facts, hours, home page order, albums, menu, focus points, event overrides, interface words | Studio for most; developer for `i18n.yml`, `home.yml`, `site.yml` |
| `site/data/tokens.json` | Design tokens. Not content: outside `inEditScope` | Developer |
| `site/templates/` | Liquid layouts, sections, components | Developer |
| `site/assets/` | CSS, two browser scripts (`site.js`, `when.js`), logo files | Developer |
| `src/` | The generator and the pure rule files it shares with the Studio | Developer |
| `src/studio/` | The Studio: local server, publish, update, follow, screens | Developer |
| `app/Studio.swift` | The Mac window around the Studio | Developer |
| `tools/*.swift` | Two small helpers: Apple Vision and Apple Translation | Developer |
| `scripts/` | Command line tools and CI checks | Developer |
| `test/` | bun tests; `test/fixture/site/` is a frozen copy of the content | Developer |
| `.github/workflows/` | `preview.yml` (pull requests), `deploy.yml` (main, and every morning), `tests.yml` (every test after a merge); `.github/scripts/` decides what a change needs | Developer |
| `docs/` | This file, the workflow, the spec, decisions, the old site's baseline | Developer |

Not in git: `dist/` (the build), `.cache/` (resized photos, compiled helpers, the Studio's state), `inbox/` (the local photo review), `*.app/`, `node_modules/`.

## The generator

About 650 lines in two files, with one hard line between them.

```mermaid
flowchart TB
  files["site/**<br/>md, yml, json, liquid"] --> build
  jpg["site/moments/*.jpg<br/>site/photos/*.jpg"] --> build
  feed["Comedy feed<br/>site.yml: events_feed"] --> build
  build["src/build.ts<br/>disk, sharp, network"] -- "Files map, photo sizes, events, base" --> render["src/render.ts<br/>pure: no fs, no network"]
  render -- "pages: out path and html" --> build
  build --> dist["dist/<br/>html, photos/, og/, assets/,<br/>events.json, events.ics, sitemap.xml,<br/>robots.txt, 404.html, favicons"]
```

- **[`src/render.ts`](../src/render.ts) is pure.** It takes a map of text files (path to text), the sizes of the photos, the merged events and a base path, and returns pages. No `fs`, no `sharp`, no `Bun.*`, no network. It parses front matter, runs Liquid (`liquidjs`) and Markdown (`marked`), builds each language, and writes structured data. Nothing checks this by machine: keep it so by hand, because it is what lets the same code run anywhere.
- **[`src/build.ts`](../src/build.ts) does everything that needs a machine.** It reads `site/`, resizes each photo to several widths in webp and jpg (cached by content hash in `.cache/photos/`), cuts squares around the focus point, makes link preview pictures (`og/`), makes favicons, writes the CSS (tokens first, then `site/assets/css/*.css`), fetches the comedy feed, fetches and resizes event flyers, calls the renderer and writes `dist/`.
- **Pure helpers** sit beside them and are shared with the Studio: `events.ts` (merge sources, repeats, `.ics`), `menu.ts` (seasons and drinks), `moment.ts` (a photo's text file), `focus.ts` (crop boxes), `hours.ts`, `tokens.ts` (tokens to CSS, contrast maths), `content.ts` (the writers for event, album and menu files), `eventfrog.ts`, `github.ts`, `slug.ts`, `scope.ts`.

### The base path

The same build must work in three places: under `/robins-coffee/` (GitHub Pages today), under `/` (the domain later, and the Studio's preview) and from `file://` (`--base relative`). So no template writes a bare path. Every link goes through the `url` or `asset` filter, and `scripts/check-links.ts` fails the build on one that does not resolve.

```
bun src/build.ts [--base /robins-coffee/ | relative] [--origin https://host] [--out dist] [--events <file or URL>]
```

### Events

Events have two sources. Hand events are files in `site/events/` (format in [`site/events/README.md`](../site/events/README.md)); the Studio writes them, also when one is imported from Eventfrog. Comedy shows come from the feed named in `site.yml` (`events_feed`), read at build time and never committed. `events.ts` merges both, drops duplicates and applies `site/data/event-overrides.yml`. If the feed cannot be read, the build uses the `events.json` the live site published last time and prints a warning on the workflow run. `deploy.yml` also runs every morning (04:40 UTC), so past events drop off without a commit.

### Languages

`site.yml` lists `languages`: English at `/`, then `/de/`, `/fr/`, `/it/`. Interface words are in `site/data/i18n.yml` and must exist in all four. A content text (caption, alt, drink, event) needs English; a missing language shows the English. Date and time words never come from `Intl`: numbers come from `wallClock()` and words from `i18n.yml`, because `Intl` gave different German on the Mac and on the build server.

### Design system

`site/data/tokens.json` is the one source of colour, type, space, radius, motion and breakpoints, for night and day. `src/tokens.ts` turns it into CSS custom properties. Tests fail on a raw colour or a typed size in CSS or a template. `/styleguide/` renders every token and component from the files themselves. The current look and the open design work are in [`design-direction.md`](design-direction.md).

## Tests

`bun test` runs everything; `bun run check` builds, checks links, then tests. Run `check` before calling a change done. `bun .github/scripts/run-tests.ts all` runs the same tests in about half the time (the Studio's files side by side); `... site` runs only the quick ones.

| File | Covers |
|---|---|
| `test/site.test.ts` | The renderer, templates, tokens, languages, the old site's facts, no typed style values |
| `test/menu.test.ts`, `content.test.ts`, `when.test.ts`, `shared.test.ts` | Menu, content writers, the browser clock script, shared helpers and the edit scope |
| `test/studio.test.ts`, `studio-content.test.ts` | The Studio's server, guard, publish, routes, on temp folders and fake GitHub |
| `test/update.test.ts`, `follow.test.ts`, `startup.test.ts` | Self-update and restore (no link under `site/`), following main (real git in temp folders), start screen, version and its changelog entry |
| `test/photos.test.ts`, `tidy.test.ts` | The photo batch tools; renaming an album, deleting a picture nothing uses, the install script |
| `test/live-content.test.ts` | The only test that reads the live `site/` |

**Tests of the code never read the live content.** They run on the frozen copy in `test/fixture/site/` (through `test/frozen.ts`). The bar changes `site/` every week; a test that counted today's albums once stopped a publish. So `live-content.test.ts` holds only rules that are true for any content, and may not count things or name a caption. A label or page field that a template needs goes into `site/` and into the frozen copy in the same change.

## Hosting, CI and the rules on GitHub

| Thing | How it is set |
|---|---|
| Pages | Served from the `gh-pages` branch, root. Only the two workflows write there |
| `deploy.yml` | On every push to `main`, every morning, and by hand: build with the Pages base (no tests), link check, replace everything on `gh-pages` except `pr-preview/`, and there remove the preview of any pull request that is no longer open. A push of notes or tests alone publishes nothing |
| `tests.yml` | On every push to `main`: every test, beside the deploy. Nothing waits for it; a failure sends a mail |
| `preview.yml` | On every pull request: the edit scope check (for `edit/...` branches), the tests its paths ask for (`.github/scripts/plan.ts`), build, link check, publish to `gh-pages` under `pr-preview/pr-<n>/`, comment the link. Removes the folder when the pull request closes. Its job is named `build`: the rule on `main` requires that check by name |
| Ruleset `main` | Pull request required, zero approvals, check `build` required, squash merge only, no force push, no deletion. Repository admins may bypass for pull requests |
| Merge settings | Squash only; the branch is deleted on merge |
| `site.yml: preview: true` | Every page is `noindex` and `robots.txt` shuts crawlers out, until the DNS cut-over flips it |

Both workflows share the concurrency group `gh-pages`, so two runs never write the branch at once.

## ROBIN's Studio

A Mac app for people who are not developers. It is a thin Swift window around a local bun server, working on a git clone of this repository.

```mermaid
flowchart TB
  subgraph bundle["ROBINs Studio.app"]
    swift["app/Studio.swift<br/>window, web view, start screen"]
  end
  swift -- "starts, reads studio-step lines" --> launch["src/studio/launch.ts<br/>self-update, then the server"]
  launch --> update["update.ts<br/>fast-forward to origin/main"]
  launch --> server["server.ts<br/>127.0.0.1 only"]
  server --> ui["Editing screen<br/>127.0.0.1:port/_studio/<br/>ui/*.ts bundled at start"]
  server --> prev["Preview<br/>localhost:port/<br/>preview.ts runs src/build.ts"]
  server --> api["API routes<br/>server.ts, content-api.ts"]
  api --> rules["Pure rules<br/>src/content.ts, hours.ts, menu.ts,<br/>guard.ts, describe.ts"]
  api --> disk["Files in site/<br/>inside inEditScope only"]
  api --> helpers["Swift helpers<br/>tools/vision.swift<br/>tools/translate.swift"]
  api --> key["macOS Keychain<br/>GitHub and Eventfrog keys"]
  server --> git["git.ts<br/>argument arrays, no shell"]
  server --> ghapi["GitHub REST<br/>src/github.ts, checks.ts"]
  disk -- "file watcher" --> prev
```

### What a person sees

The screen has six sections: opening hours; photos, album by album, with "Add a photo" and "New album" at the top (Apple Vision looks at a picture first: where to cut, the words on it, an alt text draft, a face count, and the day it was taken); the drinks menu by season (a season has a name, a first and last day and a description; a drink can be in several seasons and has its short line, what drinking it is like, ingredients with metric measures, the steps to make it and several pictures, the first being the drawing of the menu card; each drink has its own page on the site, `/menu/<slug>/`); events (by hand, from a pasted Eventfrog address, or from the bar's own Eventfrog list with a key), each with its picture and dates, and a calendar of everything that is coming up; history, where an old version can be brought back as an unpublished change; and settings (keys, version and update, the folder, the tools of this Mac).

To run it from a developer's clone: `bun run studio` (editing screen at `http://127.0.0.1:4750/_studio/`, preview at `http://localhost:4750/`; `--offline` skips the self-update and the fetches) and `bun run studio:app` to build the app. Use a clone of its own, kept on `main`, not the folder you write code in.

### Start

1. The app reads `~/Library/Application Support/ROBINs Studio/config.json` for the folder to work in, shows the start screen from its bundle and starts `src/studio/launch.ts` with bun.
2. `launch.ts` runs the self-update (`update.ts`) before any server code is loaded, so the server that starts is always the new one. It prints one `studio-step: <name>` line per step; the app passes only an a-to-z name to the start page.
3. `server.ts` bundles the screen (`ui/main.ts`) with `Bun.build`, starts the preview build and a watcher on `site/`, and answers on a port (4750 by default; the app picks a free one).

### The two origins

The editing screen is served at `http://127.0.0.1:<port>/_studio/`, the preview at `http://localhost:<port>/`. To a browser these are two origins. Every API request needs a token made new at each start plus the server's own Host and Origin (`guard.ts`). So a page of the built site, which may hold text typed by anyone with a key, can never call the API or read the token.

### Module map

| File | Job |
|---|---|
| `launch.ts`, `update.ts`, `startup.ts` | Start, self-update, version and install records, start screen steps |
| `server.ts` | Wires everything: state, events to the screen, hours, raw file route, discard, publish, follow, folder setting, history |
| `content-api.ts` | Routes for photos, albums, drinks, seasons, events, Eventfrog, calendar, translation, restore |
| `guard.ts` | Who may call the API; which paths may be written |
| `preview.ts` | Runs the real build into a "next" folder and swaps it in only when it worked |
| `git.ts` | Every git command, as argument arrays. The token goes in an Authorization header through git's environment config, never in a URL or command line |
| `publish.ts` | Publish and `settle`, on interfaces so the order of steps is tested with fakes |
| `follow.ts` | Following `main` while open |
| `history.ts` | The content-only history and restore rows |
| `describe.ts`, `detail.ts` | Plain words for a set of changed files: screen, commit subject, pull request text |
| `keychain.ts` | Keys in the macOS Keychain (service `robins-studio`) through `/usr/bin/security` |
| `config.ts` | The folder setting in the person's Library |
| `calendar.ts` | Readable dates and the events calendar |
| `strings.ts` | Every word on the Studio's screens, English only |
| `ui/` | The screen: `main.ts` (shell), `sections.ts` (registry), `content.ts` (photos, menu, events), `system.ts` (settings), `dom.ts`, `studio.css`. It only draws; rules live on the server |

Outside `src/studio/`: `src/vision.ts` and `src/translate.ts` compile the Swift helpers once into `.cache/` with `swiftc` and run them. Vision finds a crop focus, labels, text and faces for a new photo. Translation writes German, French and Italian from the English a person typed (macOS 15 or newer, language packs installed on that Mac, nothing sent to a web service). Tests use `test/fake-translate.ts`; no Swift runs in CI.

### What the Studio keeps on the Mac

| Where | What |
|---|---|
| `~/Library/Application Support/ROBINs Studio/config.json` | The folder the app edits, and where the app is |
| `~/Library/Application Support/ROBINs Studio/site/` | The clone the installer made |
| `~/Applications/ROBINs Studio.app` | The app, built on that Mac |
| `<clone>/.cache/studio/update.json`, `installed.json` | The last update report; when this Mac first ran this version |
| `<clone>/.cache/studio/follow-note.json`, `kept/<time>/` | The note about a clash with another Mac, and the copies of what was replaced |
| `<clone>/.cache/vision`, `.cache/translate` | The compiled Swift helpers |
| macOS Keychain, service `robins-studio` | The GitHub key and the Eventfrog key |

### The rules the Studio never breaks

These are held by tests. Keep them when changing it.

- It listens on 127.0.0.1 only and stops with the app.
- It writes only paths inside `inEditScope`, built from checked slugs under fixed folders. A request never names a path of its own, apart from the raw file route, which takes `.md` and `.yml` inside the scope.
- It pushes only a branch named `edit/...`. Never `main`, never `gh-pages`.
- It stages files by name and refuses to commit anything outside the scope.
- Keys are never in a file, a URL, a command line or a log.
- The self-update takes code only from the clone's own `origin`, only on `main`, only by fast-forward, never over a local change to the same file.
- Following `main` while open moves content and paperwork (docs, tests, workflows) only, never code. It never stages, commits or pushes.
- A failure never throws typed work away.

## How a change gets made

There are two lanes. Which one a change is in is decided by its paths.

```mermaid
flowchart TB
  q{"Does every changed file<br/>pass inEditScope?"}
  q -- "yes: content" --> c1["Studio: edit, preview, Publish<br/>or by hand on a branch"]
  c1 --> c2["Pull request on edit/...<br/>scope check, build check"]
  c2 --> c3["Squash merge by the Studio"]
  q -- "no: code, templates, tokens, docs" --> d1["Developer: branch from main"]
  d1 --> d2["bun run check, look in a browser<br/>desktop and 390 px, day and night"]
  d2 --> d3["Pull request, preview link<br/>build check"]
  d3 --> d4["Owner merges (squash)"]
  c3 --> live["deploy.yml builds main<br/>live in two to three minutes"]
  d4 --> live
  d4 -. "if it touched src/studio/, app/, package.json" .-> rel["Each Studio takes it<br/>at its next start"]
```

### A code change, step by step

1. Branch from an up to date `main`. Use your own clone, not the Studio's folder: the Studio publishes only from `main` and its preview shows whatever its folder holds.
2. Make the change. The table "Adding things" in [`CLAUDE.md`](../CLAUDE.md) says which files each kind of addition touches.
3. `bun run check`. Then `bun run build:local` and open `dist/index.html`, or `bun run studio` for the live preview, and look at desktop and 390 px in both themes (`?theme=day`, `?theme=night`).
4. Open a pull request. `preview.yml` posts a link to the built site under `/pr-preview/pr-<n>/`.
5. Merge when the `build` check is green. Squash is the only method. `deploy.yml` publishes it.

Keep a content change and a code change in separate commits on `main` when the bar should see the content change in the Studio's history: a commit is a history row only when every file in it is inside `inEditScope`.

### Releasing a Studio change

A merge is the release, so:

- Raise `version` in `src/studio/version.json` and add a `## <version>` entry at the top of `src/studio/CHANGELOG.md`, written for the person using the Studio. A test fails without the entry.
- Every word on a screen goes in `src/studio/strings.ts`.
- A rule that can be decided without a screen goes in a pure file with a test, not in `ui/`.
- Each Mac takes the new code at its next start. A change to `package.json` or `bun.lock` makes it run `bun install`; a change under `app/` or to `scripts/build-app.ts` makes it rebuild the app, which is used from the start after that.
- While a Studio is open it does not take new code. It shows a note asking for a restart, and stops following content until then. A merge of docs, tests or workflows alone does not do this (`isPaperwork` in `src/scope.ts`).
- There is no staged rollout and no rollback button. To take a release back, merge a revert; the Macs pick it up at their next start.

### Where to put what

| I want to | Look at |
|---|---|
| Change how a page looks | `site/templates/`, `site/assets/css/site.css`, tokens in `site/data/tokens.json` |
| Add a field to a kind of content | Its pure file in `src/` (`menu.ts`, `events.ts`, `moment.ts`, `content.ts`), the template, the frozen copy in `test/fixture/site/`, then the Studio form |
| Add a form to the Studio | A route in `content-api.ts`, its rules in `src/content.ts`, a section in `ui/content.ts` and `ui/sections.ts`, words in `strings.ts`, a phrase in `describe.ts` |
| Let the Studio edit a new kind of file | `inEditScope` in `src/scope.ts` (it must import nothing), then `guard.ts` and tests |
| Change what happens on Publish | `src/studio/publish.ts` and its tests in `test/studio.test.ts` |
| Change the build on GitHub | `.github/workflows/`. The job name `build` is required by the rule on `main` |
| Install the Studio on a new Mac | The page `/studio/` (`site/content/en/studio.md`), which runs `scripts/install-studio.sh` |

## What is not built, and known limits

- The site is still a preview (`preview: true`); DNS for robins-coffee.ch has not moved. Stages and milestones are in [`spec.md`](spec.md), section 13.
- The contact form opens the visitor's mail app; there is no sender (`decisions/2026-11-15-contact-form.md`).
- The Eventfrog list with a key is tested only against a made-up answer; the bar has no key yet.
- The app is not signed. It is built on each Mac, which is why macOS lets it run.
- French and Italian page copy was machine written and wants a native reader.
- Following `main` (0.12.4): the note on the screen and typed text surviving a follow were tested without a browser only. Kept copies in `.cache/studio/kept/` are never cleaned up. A Studio whose folder waits on an `edit/...` branch is not followed until its change is merged.
- The Studio's known limits at each step are listed in `decisions/2026-11-20-studio.md`.

## Reading order for someone new

1. [`README.md`](../README.md): run it.
2. This file.
3. [`publishing-workflow.md`](publishing-workflow.md): how a content change goes live.
4. [`CLAUDE.md`](../CLAUDE.md): the rules that bite, and the table of how to add each kind of thing.
5. [`decisions/`](decisions/), newest first, when you wonder why something is the way it is.
6. [`spec.md`](spec.md): the original plan. Parts of it are history; it says so where.
