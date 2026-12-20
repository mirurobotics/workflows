// Skips the model review when a push only merged the base branch in.
// When the PR's own changes, file by file and blob by blob, are the ones
// Claude approved at the last reviewed head, the approval carries over
// to the new head and the summary comment records the new head, so the
// next round's delta starts there. Any doubt or error means a full
// review: skipping is only ever a saving.

const path = require('path')
const { findSummary } = require('./collect.js')
const { gitClient, isAncestor } = require('./diff.js')
const { carried, carriedBody } = require('./record.js')


// Each changed file's modes, blob ids and path, from the head's merge
// base with the base branch. Equal exactly when the PR's changes are.
// A head with two merge bases could pick the one that hides a change,
// so it is reviewed in full.
async function ownChanges (git, base, head) {
  const bases = (await git(['merge-base', '--all', base, head])).trim().split('\n')
  if (bases.length !== 1) throw new Error(`${head.slice(0, 7)} has ${bases.length} merge bases with the base branch`)
  const from = bases[0]
  return git(['diff', '--raw', '-z', '--full-index', '--no-renames', '--no-ext-diff', '--ignore-submodules=none', from, head])
}

// The newest status in the review's context on sha is a success that
// GitHub Actions set, so a status anyone else set is never carried.
async function approved (github, context, sha, statusContext) {
  const { data } = await github.rest.repos.listCommitStatusesForRef({ ...context.repo, ref: sha, per_page: 100 })
  const newest = data.find((s) => s.context === statusContext)
  return newest?.state === 'success' && newest.creator?.login === 'github-actions[bot]'
}

// True when the approval carried over to the head and the review can be
// skipped.
async function carry ({ github, context, core, exec, env = process.env, git }) {
  try {
    const pr = context.payload.pull_request
    const comments = await github.paginate(github.rest.issues.listComments, { ...context.repo, issue_number: pr.number, per_page: 100 })
    const { id, lastSha } = findSummary(comments, 'review')
    git ??= gitClient({ exec, cwd: path.join(env.GITHUB_WORKSPACE, 'pr-head') })
    if (!lastSha || lastSha === env.SHA || !(await isAncestor(git, lastSha, env.SHA))) return false
    if (!(await approved(github, context, lastSha, env.STATUS_CONTEXT))) return false
    if (await ownChanges(git, pr.base.sha, lastSha) !== await ownChanges(git, pr.base.sha, env.SHA)) return false

    // Status first: a summary pointing at a head without the status
    // would make the fallback review an empty delta.
    await carried({ github, context, env })
    const summary = comments.find((c) => String(c.id) === id)
    await github.rest.issues.updateComment({ ...context.repo, comment_id: Number(id), body: carriedBody(summary.body ?? '', env.SHA) })
    core.info(`Only the base branch was merged in since ${lastSha.slice(0, 7)}; its approval carries over`)
    return true
  } catch (err) {
    core.warning(`Reviewing in full: ${err.message}`)
    return false
  }
}

module.exports = { carry }
