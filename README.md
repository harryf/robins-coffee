# ROBIN's Bar & Coffee website

The new site for [robins-coffee.ch](https://robins-coffee.ch/), a coffee bar and cocktail bar at Zähringerstrasse 33 in Zürich's Old Town. Preview: <https://harryf.github.io/robins-coffee/>.

Three things live in this repository:

- **The content** (`site/`): pages, photos, events, the menu, opening hours, in four languages.
- **The generator** (`src/`): bun, TypeScript and Liquid templates turn the content into a static site, deployed to GitHub Pages from `main`.
- **ROBIN's Studio** (`src/studio/`, `app/`): a Mac app the bar staff change the content with. It previews with the same build and publishes through pull requests.

## Run it

You need [bun](https://bun.sh) (CI runs 1.4.2). The site and the tests need nothing else, on any system.

```
bun install
bun run build:local    # writes dist/ with relative links: open dist/index.html from disk
bun run check          # build, link check and tests; run it before calling a change done
bun run studio         # the Studio in a browser (a Mac with Apple's command line tools)
```

The build reads the comedy calendar from the network; offline it warns and carries on. More commands and flags are in [docs/architecture.md](docs/architecture.md).

## Where things are

| Path | What |
|---|---|
| `site/` | Content, data, templates and assets: everything a page is made of |
| `src/` | The generator; `src/studio/` is the Studio |
| `app/`, `tools/` | The Studio's Mac window, and its two Swift helpers (Apple Vision, Apple Translation) |
| `scripts/` | Command line tools, CI checks, the Studio's installer |
| `test/` | bun tests; they run on a frozen copy of the content in `test/fixture/site/` |
| `.github/workflows/` | `preview.yml` for every pull request, `deploy.yml` for `main`, `tests.yml` for every test after a merge |
| `docs/` | Everything below |

## Documentation

| Read | For |
|---|---|
| [docs/architecture.md](docs/architecture.md) | The parts, how the generator and the Studio work, how a code change is made and released |
| [docs/publishing-workflow.md](docs/publishing-workflow.md) | How a change goes from the Studio through a pull request to the live site, several Macs at once, and what to do when one is stuck |
| [docs/content-by-hand.md](docs/content-by-hand.md) | Adding photos, albums and events from the command line, without the Studio |
| [CLAUDE.md](CLAUDE.md) | The rules that tests and reviews enforce, and how to add each kind of thing. Written for Claude Code, and as useful to a person |
| [docs/decisions/](docs/decisions/) | Why things are the way they are, one dated file per decision |
| [docs/spec.md](docs/spec.md), [docs/design-direction.md](docs/design-direction.md) | The plan with its milestones, and the look |
| [src/studio/CHANGELOG.md](src/studio/CHANGELOG.md) | What each version of the Studio changed |

## How a change goes live

Open a pull request. CI tests it (a change to the site alone skips the Studio's slow tests), builds it, checks every link and posts a preview under `/pr-preview/pr-<number>/`. `main` takes changes only through a pull request with a green `build` check, squash merged; the merge deploys in two to three minutes.

A merge that touches `src/studio/`, `app/` or `package.json` is also a release of the Studio to the bar's Macs, which update themselves at their next start. Raise `src/studio/version.json` and add the entry to the changelog.

This repository is public and its history is permanent: no secret, and no photo of a person that has not been cleared, is ever committed.

## The Studio on a Mac

Give the person this page: <https://harryf.github.io/robins-coffee/studio/>. Its one line installs everything and puts the app in `~/Applications`.
