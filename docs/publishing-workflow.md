# From the Studio to the live site: the workflow

How a change made in ROBIN's Studio on a Mac at the bar becomes the page a visitor sees on GitHub Pages, and what keeps several Macs in step. For the parts and where their code is, read [architecture.md](architecture.md) first.

Every time and number below is in the code; the file is named beside it.

## The short version

```mermaid
flowchart LR
  a["Edit in the Studio<br/>files change in the clone"] --> b["Preview rebuilds<br/>the real build, locally"]
  b --> c["Publish"]
  c --> d["Branch edit/...<br/>commit, push"]
  d --> e["Pull request"]
  e --> f["Check build<br/>preview.yml"]
  f --> g["Squash merge to main"]
  g --> h["deploy.yml<br/>build, link check"]
  h --> i["gh-pages branch"]
  i --> j["Live site"]
  g --> k["Other Macs follow main<br/>within 3 minutes"]
```

Git is hidden from the person. They see: unpublished changes on the right, a Publish button, and a list of steps while it runs. From the press of Publish to the live page takes about five minutes: about three for the check, a moment for the merge, two to three for the deploy.

## Where things live while they move

| State of a change | Where it is | What the person sees |
|---|---|---|
| Saved, not published | An uncommitted file in the Mac's clone, on `main` | Listed under unpublished changes; visible in the preview |
| Being published | A commit on a local `edit/...` branch, pushed to GitHub, with a pull request | The steps of Publish, one by one |
| Sent, held back by GitHub | The same branch and pull request, open | "Sent, not live yet" |
| Merged | One squashed commit on `main` | "Live", then a row in History |
| Deployed | Files on the `gh-pages` branch | The public page |

An unpublished change is a plain file difference. Nothing is committed until Publish. That is why the update and follow steps below care so much about "files changed here".

## 1. Start: the Studio updates itself

Code: [`src/studio/launch.ts`](../src/studio/launch.ts), [`update.ts`](../src/studio/update.ts).

Before the server's code is loaded, the launcher fetches `main` from the clone's own `origin` and fast-forwards the folder to it. This is how a Mac gets both new content and a new Studio.

```mermaid
flowchart TB
  s["App starts launch.ts"] --> b{"On main?"}
  b -- "no" --> skipB["Skipped: branch"]
  b -- "yes" --> f{"Fetch worked?"}
  f -- "no" --> skipF["Skipped: fetch"]
  f -- "yes" --> same{"Already at origin/main?"}
  same -- "yes" --> cur["Current"]
  same -- "no" --> anc{"Local main behind only?"}
  anc -- "no, it has commits of its own" --> skipD["Skipped: diverged"]
  anc -- "yes" --> ov{"Incoming file also<br/>changed here, unpublished?"}
  ov -- "yes" --> skipO["Skipped: overlap"]
  ov -- "no" --> ff["Fast-forward"]
  ff --> pk{"package.json or bun.lock changed?"}
  pk -- "yes" --> inst["bun install"]
  pk -- "no" --> sh
  inst --> sh{"app/ or build-app.ts changed?"}
  sh -- "yes" --> reb["Rebuild the app<br/>used from the next start"]
  sh -- "no" --> done["Updated"]
  reb --> done
  skipB --> run["Server starts with what is there"]
  skipF --> run
  skipD --> run
  skipO --> run
  cur --> run
  done --> run
```

A skip is never an error: the old version starts and Settings says why. A failed `bun install` or app rebuild is tried again at the next start. The report is kept in `.cache/studio/update.json`.

After an update the first screen shows a note with the old and new version and a link to [`src/studio/CHANGELOG.md`](../src/studio/CHANGELOG.md) at that exact commit.

## 2. Edit and preview

Code: [`server.ts`](../src/studio/server.ts), [`content-api.ts`](../src/studio/content-api.ts), [`preview.ts`](../src/studio/preview.ts), rules in [`src/content.ts`](../src/content.ts).

```mermaid
sequenceDiagram
  participant P as Person
  participant U as Editing screen (127.0.0.1)
  participant S as Server
  participant T as Swift helpers
  participant D as Files in site/
  participant B as Preview (localhost)
  P->>U: Fill a form, Save
  U->>S: API request with the run's token
  S->>S: Check every field (src/content.ts)
  S->>T: Translate the English texts (de, fr, it)
  T-->>S: Texts per language, or "pack missing"
  S->>D: Write the file, inside inEditScope
  D-->>S: Watcher fires (150 ms settle)
  S->>B: Run src/build.ts into a "next" folder, swap in when it worked
  S-->>U: State changed
  U-->>P: Change listed as unpublished
  B-->>P: Preview page reloads itself
```

- A new photo is cleaned first (upright, at most 2400 px, all metadata removed) by `cleanPhoto` from `scripts/add-photo.ts`. Apple Vision then proposes where to cut it, an alt text draft and the day it was taken.
- A text is typed in English. The Mac writes German, French and Italian with Apple's Translation framework. A language whose pack is not installed is left out, and the site shows English there.
- A build that fails leaves the last good preview standing, and Publish refuses to start (`build`).
- **Discard** puts one file back to what is live. **Restore this version** (History) brings all content files back to how they were at an older commit, as an unpublished change. It moves no branch and is refused while other unpublished changes exist.

## 3. Publish

Code: [`publish.ts`](../src/studio/publish.ts), [`git.ts`](../src/studio/git.ts), [`src/github.ts`](../src/github.ts), [`checks.ts`](../src/studio/checks.ts).

```mermaid
sequenceDiagram
  participant S as Studio server
  participant G as git in the clone
  participant H as GitHub API
  participant A as Actions (preview.yml)
  S->>G: Follow main first (section 6)
  S->>G: List changes against origin/main
  S->>S: Every path inside inEditScope? Else stop
  S->>H: access: may this key write?
  S->>G: branch: create edit/<date>-<words>
  S->>G: commit: stage by name, commit
  S->>H: push: the edit/ branch only
  S->>H: pull: open the pull request to main
  H->>A: pull_request event
  A->>A: Scope check with the base branch's rule
  A->>A: quick tests, build, link check
  A-->>H: Check "build" passed
  loop every 10 s, up to 15 min
    S->>H: checks: where is "build" for this commit?
  end
  S->>H: merge: squash exactly that commit, delete the branch
  S->>G: sync: fetch, switch to main, fast-forward, delete the local branch
```

The commit subject and the pull request title are plain words made from the changed files ("Opening hours updated, 2 photos added", `describe.ts`). The body holds one line per thing (`detail.ts`).

### When Publish stops

Every stop keeps the work: before the commit the edits stay in the folder, after it they stay committed on the local `edit/...` branch, and the next Publish carries on with the same branch and pull request.

| Reason in the code | What happened | What to do |
|---|---|---|
| `nothing` | No change against `main` | Nothing |
| `out_of_scope` | A file outside the content folders changed in the clone | A developer looks at the clone: someone edited code there |
| `wrong_branch` | The clone is on a branch that is neither `main` nor `edit/...` | `git switch main` in the clone |
| `no_key`, `no_write` | No GitHub key in the Keychain, or the account may not write | Settings: paste a key; accept the invitation to the repository |
| `key_rights` | GitHub answered 403: the key lacks a permission | The key needs Contents and Pull requests (read and write), or `public_repo` on a classic key. The install page `/studio/` shows it click by click |
| `build` | The local preview build fails | Fix what the preview says; the same build would fail on GitHub |
| `other_mac` | The follow step before Publish found a clash with another Mac's change | Read the note, look at the preview, press Publish again |
| `check_failed` | The `build` check failed on GitHub | Open the pull request (the Studio links it), read the failed run |
| `check_timeout` | The check did not finish in 15 minutes | Press Publish again later; it resumes |
| `busy` | A publish is already running | Wait |
| `git`, `github` | Anything else, with the tool's own message | Read the message; the pull request link is shown when there is one |

### Sent, not live yet

If the merge call answers 405 (a rule on GitHub asks for more than the check), the change counts as sent. The clone stays on its `edit/...` branch. While it is there:

```mermaid
stateDiagram-v2
  [*] --> OnMain
  OnMain --> OnEditBranch: Publish
  OnEditBranch --> OnMain: merged by the Studio
  OnEditBranch --> Waiting: GitHub holds the merge back (405)
  Waiting --> Waiting: asked every 60 s (settle)
  Waiting --> OnMain: pull request merged, by anyone
  Waiting --> Closed: pull request closed unmerged
  Waiting --> Waiting: Publish these too adds new edits
```

`settle` in `publish.ts` asks GitHub about the branch's pull request at start, after each publish and every 60 seconds. When it was merged, by this Studio earlier, by another person or by hand, the clone goes back to an up to date `main`; edits made in between come along. Only a pull request that holds exactly the clone's commit counts, so a commit made since is never thrown away. The self-update and the follow step do nothing on an `edit/...` branch.

Today the rule on `main` asks for zero approvals, so this state is rare ([decision of 5 Dec 2026](decisions/2026-12-05-direct-publish.md)).

## 4. What GitHub does with a pull request

Code: [`.github/workflows/preview.yml`](../.github/workflows/preview.yml), [`scripts/check-edit-scope.ts`](../scripts/check-edit-scope.ts), [`src/scope.ts`](../src/scope.ts).

1. **Scope check**, only for a branch named `edit/...`: the changed paths are run through `inEditScope` as the base branch has it, before anything from the pull request is installed or run. A Studio that went wrong cannot loosen its own guard. `src/scope.ts` imports nothing for this reason.
2. `.github/scripts/plan.ts` reads the changed paths and says what the change needs. Notes alone (`docs/`, `README.md`, `CLAUDE.md`): nothing. The site alone (`site/`, which is all a Studio change can be): the quick tests, about ten seconds. Anything else, and any path the plan does not know: every test, the Studio's files side by side (`.github/scripts/run-tests.ts`).
3. Build with the preview's base path, link check. Skipped when only notes or tests changed.
4. The built site is copied to `gh-pages` under `pr-preview/pr-<number>/` and the link is posted on the pull request. The folder is removed when the pull request closes.

The job is named `build`. The ruleset on `main` requires a check with that name, and the Studio asks for it by that name (`CHECK_NAME` in `checks.ts`). Rename one and Publish waits for ever.

The scope check guards against a mistake, not against a person: someone with write access can name a branch otherwise. Harry decided on 20 Nov 2026 that the git history is enough for that case.

## 5. Deploy

Code: [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml).

Every push to `main` builds with the Pages base (`/robins-coffee/` today), checks the links and replaces the content of `gh-pages`, keeping `pr-preview/`. It also removes the preview folder of any pull request that is merged or closed, in case that pull request's own clean-up run was cancelled. GitHub Pages serves that branch. Nothing commits to `main`.

The deploy runs no tests: the pull request ran them. `tests.yml` ("Full tests") runs every test on every push to `main`, beside the deploy and never in its way, and GitHub sends a mail when it fails. That is where a site change that breaks a Studio test shows up, since its pull request skipped those. A push that changed only notes or tests since the commit that is live publishes nothing.

The same workflow runs every morning at 04:40 UTC with no commit: it reads the comedy feed again and drops past events. If the feed is down it uses the `events.json` the live site published last and warns on the run.

| Layout of `gh-pages` | From |
|---|---|
| `/` (pages, `photos/`, `og/`, `assets/`, `events.json`, `events.ics`, `sitemap.xml`) | `deploy.yml`, from `main` |
| `/pr-preview/pr-<n>/` | `preview.yml`, one per open pull request |

Never push to `gh-pages` by hand.

## 6. Several Macs: following main while open

Code: [`follow.ts`](../src/studio/follow.ts), the clock in `server.ts` (`FOLLOW_MS`, 3 minutes).

Two people may have the Studio open at once. Without this step a Mac would learn of the other's publish only at its next start. So an open Studio on `main` fetches every 3 minutes, and once more just before each Publish.

```mermaid
flowchart TB
  t["Every 3 min, and before Publish"] --> b{"On main,<br/>no publish running?"}
  b -- "no" --> away["Do nothing"]
  b -- "yes" --> f{"Fetch worked?"}
  f -- "no" --> off["Do nothing, no error"]
  f -- "yes" --> mv{"origin/main moved?"}
  mv -- "no" --> cur["Current"]
  mv -- "yes" --> code{"Any incoming file that is<br/>neither content nor paperwork?"}
  code -- "yes" --> rs["Move nothing.<br/>Note: restart to update"]
  code -- "no" --> cl{"Incoming file also<br/>changed here, unpublished?"}
  cl -- "no" --> ff["Fast-forward.<br/>Local changes untouched"]
  cl -- "yes" --> keep["Copy the local version to<br/>.cache/studio/kept/time/"]
  keep --> merge["Text: three way merge,<br/>the other Mac wins clashing lines.<br/>Photo or unmergeable: the other Mac's file"]
  merge --> note["Note on the screen until closed:<br/>which files, where the copies are"]
  ff --> reb["Preview rebuilds"]
  note --> reb
```

The rules, in Harry's words when he asked for it: no clobbering of local changes unless there is a merge conflict; in a conflict the remote copy wins, and the app tells the person what it did.

| Case | What happens |
|---|---|
| No clash | Local unpublished changes stay as they are, also in a file the other Mac changed in other lines |
| Clash | The other Mac's lines win. The local version of the whole file is copied aside first, so a crash halfway loses nothing. A copy is removed again if the merge turned out to lose nothing |
| Before Publish | A clash stops that Publish (`other_mac`), so the person sees the note and the preview before sending |
| New Studio code on `main` | Nothing moves while the Studio is open. The screen asks for a restart, and following pauses until then |
| Docs, tests or workflows on `main` | They come in with the fast-forward, with no note: no running Studio reads them (`isPaperwork` in `src/scope.ts`, since 0.12.5). The one exception: a doc that was also edited in that folder waits for the next start, like code |

It never stages, commits or pushes.

Open point: the note and typed text surviving a follow are covered by tests with fakes and real git, not yet seen in a browser with two Macs.

## 7. A code change next to all this

A developer's pull request goes the same way from step 4 on: check `build`, squash merge, deploy. The differences:

| | Content change from the Studio | Code change by a developer |
|---|---|---|
| Branch | `edit/<date>-<words>`, made by the Studio | Any other name |
| Scope check | Runs | Does not run |
| Who merges | The Studio, as soon as the check is green | The owner, after a look at the preview link |
| Shows in the Studio's History | Yes | No, unless the commit touched only content |
| Reaches other Macs | Within 3 minutes while open | At each Mac's next start |

Work in your own clone. The Studio's folder (`~/Library/Application Support/ROBINs Studio/site`) is for the Studio: it must stay on `main`, and a code edit there blocks Publish with `out_of_scope`.

## 8. When a Mac is stuck

| Sign | Likely cause | Way out |
|---|---|---|
| Settings says the update was skipped: `branch` | The clone sits on an old `edit/...` branch whose pull request is not merged, or was merged with a different commit | Merge or close the pull request. If the work is already live: `git -C "$HOME/Library/Application Support/ROBINs Studio/site" switch main`, then start the Studio |
| Skipped: `diverged` | Someone committed on the clone's `main` by hand | Move that commit to a branch, reset `main` to `origin/main`. A developer's job; the follow step also does nothing in this state, silently |
| Skipped: `overlap` | An unpublished change touches a file the update also changes | Publish or discard it, then restart |
| Skipped: `fetch` | No network, or GitHub out of reach | Nothing; it tries at the next start |
| Failed: `install` or `app` | `bun install` or the app rebuild failed | Restart; it tries again. Else run `bun install` in the clone and read the error |
| "This Mac could not translate" | macOS older than 15, Apple's tools missing, or language packs not downloaded | System Settings, General, Language and Region, Translation Languages: download German, French, Italian. Test, once the Studio has tried to translate (that builds the helper): `echo '{"source":"en","targets":["de","fr","it"],"texts":[]}' \| .cache/translate` in the clone; each language should say `ok`, not `missing` |
| A change looks sent twice | It is "Sent, not live yet": one pull request, held back | Look at the pull request on GitHub; merging it brings the Mac home within a minute |
| Site did not change after "Live" | The deploy takes two to three minutes; or the deploy run failed | Actions tab on GitHub, workflow Deploy |

To put the Studio on a new Mac, or repair one from scratch, run the line on the install page again (`/studio/`, [`scripts/install-studio.sh`](../scripts/install-studio.sh)). It is safe to run twice and keeps the clone.
