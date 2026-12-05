# Everyone with a key publishes directly

5 December 2026. Decided by Harry.

**Before.** The Studio merged a change only for the owner of the repository. Elias's first publish (pull request 41) stopped at "waits for a yes from the owner". The panel still listed the change as unpublished with Publish open, so a second press looked like a second send. The folder stayed on its `edit/...` branch, where the Studio skips its own updates.

**Now.**

- Publish runs the same way for everyone whose key may write: branch, pull request, `build` check, squash merge, back to `main`. The rule on `main` asks for zero approvals, so GitHub lets it through. The check is the gate.
- If GitHub holds a merge back all the same (405, a rule that asks for more), the change counts as sent. The panel says "Sent, not live yet" and offers no Publish for it. Edits made after that are listed as "New since then" with "Publish these too", which adds them to the same pull request.
- The Studio asks GitHub at start, after each publish and each minute while the folder is on an edit branch (`settle` in `src/studio/publish.ts`). A merged pull request brings the folder back to an up to date `main`; edits made in between come along. Only a pull request that holds exactly the folder's commit counts, so a commit made here since is never thrown away.

**What this gives up.** A second pair of eyes before Elias's changes go live. The history and Restore in the Studio are the way back.
