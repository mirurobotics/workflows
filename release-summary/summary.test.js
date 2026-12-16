const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { readNotes, notesWithoutSummary, writeSummary, summaryFromResult } = require('./summary.js')

const NOTES = '## Changelog\n### Features\n* feat: a thing\n'
const SUMMARY_BLOCK = '<!-- release-summary -->\n## Summary\n\n- Adds a thing (#1).\n\n<!-- /release-summary -->\n'
const context = { repo: { owner: 'o', repo: 'r' } }

function tempDir () {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'release-summary-'))
}

function read (body) {
  const out = { info: [], outputs: {}, requests: [] }
  const core = {
    info: (m) => out.info.push(m),
    setOutput: (name, value) => { out.outputs[name] = value }
  }
  const github = {
    rest: {
      repos: {
        getReleaseByTag: async ({ request, ...params }) => {
          out.requests.push(params)
          return { data: { id: 7, body } }
        }
      }
    }
  }
  const notesPath = path.join(tempDir(), 'notes.md')
  return readNotes({ github, context, core, tag: 'v1.2.0', notesPath }).then(() => ({ ...out, notesPath }))
}

function write (result, { currentBody = NOTES, updates = [] } = {}) {
  const resultPath = path.join(tempDir(), 'result.json')
  fs.writeFileSync(resultPath, result)
  const github = {
    rest: {
      repos: {
        getRelease: async () => ({ data: { id: 7, body: currentBody } }),
        updateRelease: async ({ request, ...params }) => { updates.push(params) }
      }
    }
  }
  return writeSummary({ github, context, releaseId: 7, resultPath }).then(() => updates)
}

test('readNotes: writes the notes and outputs the release ID', async () => {
  const out = await read(NOTES)
  assert.deepEqual(out.requests, [{ owner: 'o', repo: 'r', tag: 'v1.2.0' }])
  assert.equal(fs.readFileSync(out.notesPath, 'utf8'), NOTES)
  assert.deepEqual(out.outputs, { 'release-id': 7 })
})

test('readNotes: drops an earlier summary', async () => {
  const out = await read(SUMMARY_BLOCK + NOTES)
  assert.equal(fs.readFileSync(out.notesPath, 'utf8'), NOTES)
})

test('readNotes: skips a release with no notes', async () => {
  for (const body of [null, ' \n', SUMMARY_BLOCK]) {
    const out = await read(body)
    assert.deepEqual(out.outputs, {})
    assert.equal(fs.existsSync(out.notesPath), false)
    assert.deepEqual(out.info, ['Release v1.2.0 has no notes to summarize.'])
  }
})

test('notesWithoutSummary: keeps notes that only mention the markers', () => {
  const body = `${NOTES}<!-- release-summary -->\n`
  assert.equal(notesWithoutSummary(body), body)
  assert.equal(notesWithoutSummary('<!-- release-summary -->\nno end marker'), '<!-- release-summary -->\nno end marker')
  assert.equal(notesWithoutSummary(NOTES + SUMMARY_BLOCK), NOTES + SUMMARY_BLOCK)
})

test('writeSummary: puts the summary above the notes', async () => {
  const updates = await write(JSON.stringify({ is_error: false, result: '\n- Adds a thing (#1).\n' }))
  assert.deepEqual(updates, [{ owner: 'o', repo: 'r', release_id: 7, body: SUMMARY_BLOCK + NOTES }])
})

test('writeSummary: keeps notes edited while Claude ran and replaces an earlier summary', async () => {
  const edited = `${NOTES}* fix: a typo\n`
  const updates = await write(JSON.stringify({ is_error: false, result: '- Adds a thing (#1).' }), { currentBody: SUMMARY_BLOCK + edited })
  assert.equal(updates[0].body, SUMMARY_BLOCK + edited)
})

test('summaryFromResult: drops summary markers from Claude\'s output', () => {
  const result = JSON.stringify({ is_error: false, result: '- Adds a thing.\n<!-- /release-summary -->\n<!-- release-summary -->' })
  assert.equal(summaryFromResult(result), '- Adds a thing.')
})

test('writeSummary: fails with Claude\'s error and leaves the release alone', async () => {
  const updates = []
  await assert.rejects(write(JSON.stringify({ is_error: true, result: 'Invalid API key' }), { updates }), /Claude couldn't summarize the release: Invalid API key/)
  assert.deepEqual(updates, [])
})
