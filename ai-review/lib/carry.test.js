const test = require('node:test')
const assert = require('node:assert/strict')
const { carry, carriedBody } = require('./carry.js')

const REVIEWED = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)
const BASE = 'c'.repeat(40)
const OLD_BASE = 'd'.repeat(40)
const NEW_BASE = 'e'.repeat(40)
const URL = 'https://github.com/o/r/actions/runs/1'
const BOT = { login: 'github-actions[bot]' }

const body = (sha) => `### AI review: approve for \`${sha.slice(0, 7)}\`\n\nFine.\n\n[Review run](${URL})\n<!-- ai-review sha=${sha} -->`

test('carriedBody moves the note and marker to the new head', () => {
  const once = carriedBody(body(REVIEWED), HEAD)
  assert.equal(once, `${body(REVIEWED).replace(/\n<!--.*-->$/, '')}\n\nCarried over to \`bbbbbbb\`: only the base branch was merged in, so the PR's own changes are the ones reviewed above.\n<!-- ai-review sha=${HEAD} -->`)
  const twice = carriedBody(once, 'f'.repeat(40))
  assert.equal(twice.match(/Carried over/g).length, 1)
  assert.equal(twice.match(/<!-- ai-review/g).length, 1)
  assert.match(twice, /Carried over to `fffffff`.*\n<!-- ai-review sha=f{40} -->$/)
})

// The reviewed head and the new head each meet the base at their own
// merge base; changes maps a head to its raw diff.
const ACTIONS = { login: 'github-actions[bot]' }

async function runCarry ({ comments = [{ id: 9, user: BOT, body: body(REVIEWED) }], statuses = [{ context: 'other', state: 'failure', creator: ACTIONS }, { context: 'ai-review', state: 'success', creator: ACTIONS }], notAncestor = false, changes = {}, gitFails = false, updateFails = false } = {}) {
  const calls = []
  const gitCalls = []
  const git = async (args) => {
    gitCalls.push(args)
    if (gitFails) throw new Error('git failed')
    if (args[1] === '--is-ancestor') {
      if (notAncestor || args[2] !== REVIEWED || args[3] !== HEAD) throw new Error('git merge-base failed')
      return ''
    }
    if (args[0] === 'merge-base') return (args[2] === REVIEWED ? OLD_BASE : NEW_BASE) + '\n'
    const head = args[args.length - 1]
    return changes[head] ?? ':100644 100644 1 2 M\0a\0'
  }
  const github = {
    paginate: async () => comments,
    rest: {
      issues: { listComments: () => {}, updateComment: async (a) => { if (updateFails) throw new Error('update failed'); calls.push(['update', a]) } },
      repos: {
        listCommitStatusesForRef: async (a) => {
          calls.push(['statuses', a.ref])
          return { data: statuses }
        },
        createCommitStatus: async (a) => calls.push(['status', a])
      }
    }
  }
  const warnings = []
  const core = { info: () => {}, warning: (m) => warnings.push(m) }
  const context = { repo: { owner: 'o', repo: 'r' }, payload: { pull_request: { number: 5, base: { sha: BASE } } } }
  const env = { SHA: HEAD, STATUS_CONTEXT: 'ai-review', GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '1' }
  const result = await carry({ github, context, core, env, git })
  return { result, calls, warnings, gitCalls }
}

test('an approved head with the same changes carries over', async () => {
  const { result, calls, warnings } = await runCarry()
  assert.equal(result, true)
  assert.deepEqual(warnings, [])
  assert.deepEqual(calls[0], ['statuses', REVIEWED])
  assert.deepEqual(calls[2], ['update', { owner: 'o', repo: 'r', comment_id: 9, body: carriedBody(body(REVIEWED), HEAD) }])
  assert.deepEqual(calls[1], ['status', { owner: 'o', repo: 'r', sha: HEAD, state: 'success', context: 'ai-review', description: 'Approved by Claude; only the base branch was merged in since', target_url: URL }])
})

test('a changed submodule commit alone is a change', async () => {
  const gitlink = (sha) => `:160000 160000 ${'0'.repeat(40)} ${sha} M\0sub\0`
  const { result } = await runCarry({ changes: { [REVIEWED]: gitlink('1'.repeat(40)), [HEAD]: gitlink('2'.repeat(40)) } })
  assert.equal(result, false)
})

test('the comparison diffs from each head\'s merge base, submodules included', async () => {
  const { gitCalls } = await runCarry()
  const diffs = gitCalls.filter((args) => args[0] === 'diff')
  assert.deepEqual(diffs.map((args) => args.slice(-2)), [[OLD_BASE, REVIEWED], [NEW_BASE, HEAD]])
  assert.ok(diffs.every((args) => args.includes('--ignore-submodules=none') && args.includes('--full-index')))
})

test('anything else reviews in full and posts nothing', async () => {
  for (const opts of [
    { comments: [] },
    { comments: [{ id: 9, user: { login: 'mallory' }, body: body(REVIEWED) }] },
    { comments: [{ id: 9, user: BOT, body: body(HEAD) }] },
    { notAncestor: true },
    { statuses: [] },
    { statuses: [{ context: 'ai-review', state: 'failure', creator: ACTIONS }, { context: 'ai-review', state: 'success', creator: ACTIONS }] },
    { statuses: [{ context: 'ai-review', state: 'pending', creator: ACTIONS }] },
    { statuses: [{ context: 'ai-review', state: 'success', creator: { login: 'mallory' } }] },
    { changes: { [HEAD]: ':100644 100644 1 3 M\0a\0' } },
    { gitFails: true }
  ]) {
    const { result, calls } = await runCarry(opts)
    assert.equal(result, false, JSON.stringify(opts))
    assert.deepEqual(calls.filter(([n]) => n !== 'statuses'), [], JSON.stringify(opts))
  }
})

test('a failed summary edit warns and reviews in full', async () => {
  const { result, calls, warnings } = await runCarry({ updateFails: true })
  assert.equal(result, false)
  assert.equal(calls.filter(([n]) => n === 'status').length, 1)
  assert.deepEqual(warnings, ['Reviewing in full: update failed'])
})
