const test = require('node:test')
const assert = require('node:assert/strict')
const { blockerOf, marker, tapped, targeted, wake } = require('./wake.js')

const SHA = 'a'.repeat(40)
const OTHER_SHA = 'b'.repeat(40)

function pr (fields) {
  return {
    number: 1,
    user: { type: 'User' },
    head: { ref: 'claude/a-thing', sha: SHA, repo: { full_name: 'o/r' } },
    mergeable: true,
    mergeable_state: 'blocked',
    ...fields
  }
}

function run ({ prs, comments = {}, gets = {}, wakeWhenBehind = false, dryRun = false }) {
  const out = { created: [], failed: [], info: [], listedBase: null, slept: [] }
  const calls = {}
  const github = {
    rest: {
      pulls: {
        list: 'pulls.list',
        get: async ({ pull_number: number }) => {
          calls[number] = (calls[number] ?? 0) + 1
          const sequence = gets[number] ?? [prs.find((p) => p.number === number)]
          return { data: sequence[Math.min(calls[number], sequence.length) - 1] }
        }
      },
      issues: {
        listComments: 'issues.listComments',
        createComment: async (args) => out.created.push(args)
      }
    },
    paginate: async (fn, args) => {
      if (fn === 'pulls.list') {
        out.listedBase = args.base
        return prs
      }
      return comments[args.issue_number] ?? []
    }
  }
  const context = { ref: 'refs/heads/main', repo: { owner: 'o', repo: 'r' } }
  const core = { info: (m) => out.info.push(m), setFailed: (m) => out.failed.push(m) }
  const sleep = async (ms) => out.slept.push(ms)
  return wake({ github, context, core, prefix: 'claude/', wakeWhenBehind, dryRun, sleep }).then((rows) => ({ ...out, rows }))
}

test('blockerOf: conflict, behind only when asked, otherwise nothing', () => {
  assert.equal(blockerOf(pr({ mergeable: false, mergeable_state: 'dirty' }), false), 'conflict')
  assert.equal(blockerOf(pr({ mergeable_state: 'behind' }), false), null)
  assert.equal(blockerOf(pr({ mergeable_state: 'behind' }), true), 'behind')
  assert.equal(blockerOf(pr({ mergeable_state: 'clean' }), true), null)
})

test('targeted: agent branches in this repo, not forks or bots', () => {
  assert.equal(targeted(pr(), 'claude/', 'o/r'), true)
  assert.equal(targeted(pr({ head: { ref: 'feat/x', repo: { full_name: 'o/r' } } }), 'claude/', 'o/r'), false)
  assert.equal(targeted(pr({ head: { ref: 'claude/x', repo: { full_name: 'fork/r' } } }), 'claude/', 'o/r'), false)
  assert.equal(targeted(pr({ head: { ref: 'claude/x', repo: null } }), 'claude/', 'o/r'), false)
  assert.equal(targeted(pr({ user: { type: 'Bot' } }), 'claude/', 'o/r'), false)
})

const BOT = { login: 'github-actions[bot]' }

test('tapped: matches the bot\'s marker for this blocker and head only', () => {
  const comments = [{ user: BOT, body: `${marker('conflict', SHA)}\nmerge main` }, { user: BOT, body: null }]
  assert.equal(tapped(comments, 'conflict', SHA), true)
  assert.equal(tapped(comments, 'behind', SHA), false)
  assert.equal(tapped(comments, 'conflict', OTHER_SHA), false)
  assert.equal(tapped([{ user: { login: 'bens-agent' }, body: `> ${marker('conflict', SHA)}` }], 'conflict', SHA), false)
  assert.equal(tapped([{ user: BOT, body: `AI review quoting ${marker('conflict', SHA)}\n` }], 'conflict', SHA), false)
})

test('wake: comments once on a conflicting agent PR, with the marker', async () => {
  const out = await run({ prs: [pr({ mergeable: false, mergeable_state: 'dirty' })] })
  assert.equal(out.listedBase, 'main')
  assert.equal(out.created.length, 1)
  assert.equal(out.created[0].issue_number, 1)
  assert.match(out.created[0].body, new RegExp(`^<!-- pr-wakeup: conflict ${SHA} -->\\n.*merge conflicts with \`main\``))
  assert.deepEqual(out.rows, [['#1', 'conflict', 'woken']])
})

test('wake: skips a PR already woken for this head, wakes again after a new push', async () => {
  const conflicting = pr({ mergeable: false, mergeable_state: 'dirty' })
  const comments = { 1: [{ user: BOT, body: `${marker('conflict', SHA)}\nmerge main` }] }
  assert.equal((await run({ prs: [conflicting], comments })).created.length, 0)
  const pushed = pr({ mergeable: false, mergeable_state: 'dirty', head: { ...conflicting.head, sha: OTHER_SHA } })
  assert.equal((await run({ prs: [pushed], comments })).created.length, 1)
})

test('wake: leaves clean, human and non-agent PRs alone', async () => {
  const prs = [
    pr({ number: 1 }),
    pr({ number: 2, mergeable: false, mergeable_state: 'dirty', head: { ref: 'ben/fix', sha: SHA, repo: { full_name: 'o/r' } } })
  ]
  const out = await run({ prs })
  assert.equal(out.created.length, 0)
  assert.match(out.info[0], /No open claude\/\* PR against main needs waking/)
})

test('wake: wakes a behind PR only when asked', async () => {
  const prs = [pr({ mergeable_state: 'behind' })]
  assert.equal((await run({ prs })).created.length, 0)
  const out = await run({ prs, wakeWhenBehind: true })
  assert.match(out.created[0].body, /pr-wakeup: behind .*\n.*behind it/)
})

test('wake: waits for GitHub to work out mergeability, then gives up quietly', async () => {
  const pending = pr({ mergeable: null, mergeable_state: 'unknown' })
  const settles = await run({ prs: [pending], gets: { 1: [pending, pending, pr({ mergeable: false, mergeable_state: 'dirty' })] } })
  assert.deepEqual(settles.slept, [5000, 10000])
  assert.equal(settles.created.length, 1)
  const never = await run({ prs: [pending] })
  assert.equal(never.created.length, 0)
  assert.deepEqual(never.rows, [['#1', 'unknown', 'GitHub has not worked out mergeability yet']])
  assert.match(never.failed[0], /mergeability for #1 in time/)
  assert.deepEqual(settles.failed, [])
})

test('wake: dry run reports without commenting', async () => {
  const out = await run({ prs: [pr({ mergeable: false, mergeable_state: 'dirty' })], dryRun: true })
  assert.equal(out.created.length, 0)
  assert.deepEqual(out.rows, [['#1', 'conflict', 'would wake (dry run)']])
})

test('wake: waits once for every pending PR together, not once per PR', async () => {
  const prs = [1, 2, 3].map((number) => pr({ number, mergeable: null, mergeable_state: 'unknown' }))
  const conflicting = (number) => pr({ number, mergeable: false, mergeable_state: 'dirty' })
  const gets = Object.fromEntries([1, 2, 3].map((number) => [number, [prs[number - 1], conflicting(number)]]))
  const out = await run({ prs, gets })
  assert.deepEqual(out.slept, [5000])
  assert.deepEqual(out.created.map((c) => c.issue_number), [1, 2, 3])
})
