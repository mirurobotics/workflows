const fs = require('fs')

const START = '<!-- release-summary -->'
const END = '<!-- /release-summary -->'
const API_TIMEOUT_MS = 30000

async function readNotes ({ github, context, core, tag, notesPath }) {
  const request = { signal: AbortSignal.timeout(API_TIMEOUT_MS) }
  const release = (await github.rest.repos.getReleaseByTag({ ...context.repo, tag, request })).data
  const notes = notesWithoutSummary(release.body)
  if (!notes.trim()) return core.info(`Release ${tag} has no notes to summarize.`)
  fs.writeFileSync(notesPath, notes)
  core.setOutput('release-id', release.id)
}

function notesWithoutSummary (body) {
  const text = body || ''
  const end = text.indexOf(END)
  if (!text.startsWith(START) || end === -1) return text
  return text.slice(end + END.length).trimStart()
}

async function writeSummary ({ github, context, core, releaseId, notesPath, resultPath }) {
  const summary = summaryFromResult(fs.readFileSync(resultPath, 'utf8'))
  const release = { ...context.repo, release_id: releaseId }
  const current = (await github.rest.repos.getRelease({ ...release, request: { signal: AbortSignal.timeout(API_TIMEOUT_MS) } })).data
  const notes = notesWithoutSummary(current.body)
  if (notes !== fs.readFileSync(notesPath, 'utf8')) core.warning('The release notes changed while Claude summarized them, so the summary covers the earlier notes. Re-run this job to summarize the current ones.')
  const body = bodyWithSummary(summary, notes)
  await github.rest.repos.updateRelease({ ...release, body, request: { signal: AbortSignal.timeout(API_TIMEOUT_MS) } })
}

function summaryFromResult (result) {
  const { is_error: isError, result: text } = JSON.parse(result)
  if (isError) throw new Error(`Claude couldn't summarize the release: ${text}`)
  return text.replaceAll(START, '').replaceAll(END, '').trim()
}

function bodyWithSummary (summary, notes) {
  return `${START}\n## Summary\n\n${summary}\n\n${END}\n${notes}`
}

module.exports = { readNotes, notesWithoutSummary, writeSummary, summaryFromResult, bodyWithSummary }
