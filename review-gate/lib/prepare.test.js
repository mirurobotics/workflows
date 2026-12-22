import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { prepare } from './prepare.js'

const HEAD = 'b'.repeat(40)
const BASE = 'd'.repeat(40)
const MERGE_BASE = 'e'.repeat(40)

async function runPrepare ({ body = null, hasRules = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-'))
  const rules = path.join(root, 'review-gate-rules', 'review-gate')
  fs.mkdirSync(rules, { recursive: true })
  if (hasRules) fs.writeFileSync(path.join(rules, 'needs-human.md'), 'SECRET RULES')
  const outputs = {}
  const core = { setOutput: (name, value) => { outputs[name] = value } }
  const context = { payload: { pull_request: { title: 'T', body, base: { sha: BASE } } } }
  const calls = []
  const git = async (args) => {
    calls.push(args)
    if (args[0] === 'merge-base') return `${MERGE_BASE}\n`
    return args.includes('--numstat') ? '' : 'diff --git a/f b/f\n'
  }
  await prepare({ context, core, git, env: { SHA: HEAD, GITHUB_WORKSPACE: root } })
  const read = (file) => fs.readFileSync(path.join(root, 'review-gate-context', file), 'utf8')
  return { outputs, calls, read }
}

test('the context holds the description and the diff since the merge base', async () => {
  const { calls, read } = await runPrepare({ body: 'Why.' })
  assert.equal(read('pr-description.md'), '# T\n\nWhy.\n')
  assert.equal(read('pr.diff'), 'diff --git a/f b/f\n')
  assert.deepEqual(calls[0], ['merge-base', BASE, HEAD])
  assert.deepEqual(calls[1].slice(-2), [MERGE_BASE, HEAD])
})

test('a PR with no body still gets a description', async () => {
  const { read } = await runPrepare()
  assert.equal(read('pr-description.md'), '# T\n\n\n')
})

test('the prompt names the rules file, so the log never shows the rules', async () => {
  const { outputs } = await runPrepare()
  assert.match(outputs.prompt, /^Read \.\/review-gate-rules\/review-gate\/needs-human\.md first/)
  assert.doesNotMatch(outputs.prompt + outputs.claude_args, /SECRET RULES/)
})

test('Claude can only read, and must answer the schema', async () => {
  const { outputs } = await runPrepare()
  assert.match(outputs.claude_args, /^--allowedTools "Read,Grep,Glob"$/m)
  const denied = outputs.claude_args.match(/^--disallowedTools "(.*)"$/m)[1].split(',')
  for (const rule of ['Read(./.git/**)', 'Read(//proc/**)', 'Bash', 'Write', 'WebFetch']) assert.ok(denied.includes(rule), rule)
  const schema = JSON.parse(outputs.claude_args.match(/^--json-schema '(.*)'$/m)[1])
  assert.deepEqual(schema.required, ['needs_human', 'rule', 'reason'])
})

test('missing rules fail the step', async () => {
  await assert.rejects(runPrepare({ hasRules: false }), { code: 'ENOENT' })
})
