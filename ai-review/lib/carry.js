// Skips the model review when a push only merged the base branch in.
// When the PR's own changes, file by file and blob by blob, are the ones
// Claude approved at the last reviewed head, the approval carries over
// to the new head and the summary comment records the new head, so the
// next round's delta starts there. Any doubt or error means a full
// review: skipping is only ever a saving.

const path = require('path')
const { shaMarker } = require('./summary.js')
const { findSummary } = require('./collect.js')
const { gitClient, mergeBase, isAncestor } = require('./diff.js')
const { carried } = require('./record.js')

const NOTE = /\n*Carried over to `[0-9a-f]{7}`:[^\n]*/g
const MARKER = /\n*<!-- ai-review sha=[0-9a-f]{40} -->/g

// Each changed file's modes, blob ids and path, from the head's merge
// base with the base branch. Equal exactly when the PR's changes are.
async function ownChanges (git, base, head) {
  const from = await mergeBase(git, base, head)
  return git(['diff', '--raw', '-z', '--full-index', '--no-renames', '--no-ext-diff', '--ignore-submodules=none', from, head])
}

// The summary with its note and marker moved to the new head.
function carriedBody (body, sha) {
  const kept = body.replace(MARKER, '').replace(NOTE, '').trimEnd()
  return `${kept}\n\nCarried over to \`${sha.slice(0, 7)}\`: only the base branch was merged in, so the PR's own changes are the ones reviewed above.\n${shaMarker(sha)}`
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

module.exports = { carry, carriedBody }
