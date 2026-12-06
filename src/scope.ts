// The files a Studio pull request (an edit/... branch) may touch, by repository path: page
// texts, moments, events, section photos and data, never the design tokens, templates, code
// or workflows. Each folder takes only its own kind of file, in lower case: a photo is a .jpg
// that went through the cleaning step, never an original dropped in by hand (a .HEIC, a .png),
// and a name in capitals cannot stand in for a protected file on a disk that ignores case.
// This file imports nothing on purpose: CI runs the copy from the base branch, before
// anything is installed, so a change cannot loosen its own guard (scripts/check-edit-scope.ts).
export const inEditScope = (repoPath: string) =>
  /^site\/content\/[a-z]{2}\/[a-z0-9-]+\.md$/.test(repoPath) ||
  /^site\/moments\/[a-z0-9-]+\.(jpg|md)$/.test(repoPath) ||
  /^site\/events\/([a-z0-9-]+|README)\.md$/.test(repoPath) ||
  /^site\/photos\/[a-z0-9-]+\.jpg$/.test(repoPath) ||
  /^site\/data\/[a-z0-9-]+\.yml$/.test(repoPath);

// Paperwork: files no running Studio and no build of the site ever reads: the docs, the
// tests, the workflows, and the two guides at the top. A Studio that is open may take them
// in from main beside content without a restart (src/studio/follow.ts). Nothing else is
// paperwork: not a note beside code, not the Studio's changelog (it comes with new code),
// and no path that climbs with "..".
export const isPaperwork = (repoPath: string) =>
  !repoPath.split("/").includes("..") && (/^(docs|test|\.github)\/./.test(repoPath) || /^(README|CLAUDE)\.md$/.test(repoPath));
