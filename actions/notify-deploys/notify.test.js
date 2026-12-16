const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const { message, main } = require('./notify.js')

const RUN_URL = 'https://github.com/example/repo/actions/runs/1'

function build (overrides = {}) {
  const warnings = []
  const payload = message({
    application: 'Backend',
    version: 'v1.2.3',
    previousVersion: '',
    environment: 'staging',
    link: '',
    details: '',
    extraLinks: '',
    results: 'success success',
    actor: 'octocat',
    runUrl: RUN_URL,
    warn: (text) => warnings.push(text),
    ...overrides
  })
  const [table, links] = payload.blocks.map((block) => block.text.text)
  return { payload, table, links, body: `${table}\n${links}`, warnings }
}

test('message: aligns the rows in a code block and links the run', () => {
  const { payload, body } = build()
  assert.equal(payload.text, '[Staging] Success: Backend v1.2.3')
  assert.equal(body, [
    '*Backend*',
    '```',
    'Outcome       ✅ Success',
    'Version       v1.2.3',
    'Environment   Staging',
    'Triggered by  octocat',
    '```',
    `<${RUN_URL}|View run>`
  ].join('\n'))
  assert.equal(payload.unfurl_links, false)
  assert.equal(payload.unfurl_media, false)
  assert.deepEqual(payload.blocks.map((block) => block.text.verbatim), [true, true])
})

test('message: leaves out empty rows', () => {
  const { payload, body } = build({ version: '', environment: '' })
  assert.equal(payload.text, 'Success: Backend')
  assert.doesNotMatch(body, /Version|Environment/)
})

test('message: names each environment', () => {
  assert.match(build({ environment: 'production' }).payload.text, /^\[Production\]/)
  assert.match(build({ environment: 'uat' }).payload.text, /^\[UAT\]/)
})

test('message: picks the outcome from the results', () => {
  const statuses = {
    'success failure cancelled': '❌ Failed',
    'success cancelled': '⚠️ Cancelled',
    ' success\n success ': '✅ Success',
    'success skipped': '⏭️ Skipped'
  }
  for (const [results, status] of Object.entries(statuses)) {
    assert.match(build({ results }).body, new RegExp(`Outcome {7}${status}`))
  }
})

test('message: shows the link only on success', () => {
  const link = 'https://example.com/release'
  assert.match(build({ link }).body, /<https:\/\/example\.com\/release\|Open Backend> · <https/)
  for (const results of ['failure', 'success cancelled', 'success skipped']) {
    assert.doesNotMatch(build({ link, results }).body, /Open Backend/)
  }
})

test('message: drops a link Slack cannot render, with a warning', () => {
  for (const link of ['https://example.com/a|b', 'https://example.com/a b', 'https://example.com/a<b', 'https://example.com/a>b', 'ftp://example.com']) {
    const { body, warnings } = build({ link })
    assert.doesNotMatch(body, /Open Backend/)
    assert.deepEqual(warnings, ['Dropped link: it must be an http(s) URL without whitespace, |, < or >.'])
  }
})

test('message: escapes inputs so they cannot ping or fake a link', () => {
  const { payload, body } = build({ application: '<!channel> & co', version: '<https://example.com|v1>' })
  assert.equal(payload.text, '[Staging] Success: &lt;!channel&gt; &amp; co &lt;https://example.com|v1&gt;')
  assert.match(body, /^\*&lt;!channel&gt; &amp; co\*/)
  assert.match(body, /Version {7}&lt;https:\/\/example\.com\|v1&gt;/)
  const linked = build({ application: '<!channel> & co', link: 'https://example.com/release' }).body
  assert.match(linked, /<https:\/\/example\.com\/release\|Open &lt;!channel&gt; &amp; co>/)
})

test('message: rejects missing required inputs', () => {
  assert.throws(() => build({ application: '' }), /application and results inputs are required/)
  assert.throws(() => build({ results: '  ' }), /application and results inputs are required/)
})

test('message: rejects an unknown environment', () => {
  for (const environment of ['prod', 'toString']) {
    assert.throws(() => build({ environment }), /must be production, staging, uat or empty/)
  }
})

test('message: shows the version it replaces when it differs', () => {
  assert.match(build({ previousVersion: 'v1.2.1' }).body, /Version {7}v1\.2\.1 → v1\.2\.3\n/)
  assert.match(build({ previousVersion: 'v1.2.3' }).body, /Version {7}v1\.2\.3\n/)
  assert.doesNotMatch(build({ previousVersion: 'v1.2.1', version: '' }).body, /Version/)
})

test('message: adds detail rows, aligned with the others', () => {
  const details = 'Infrastructure: 9d0af41\n\n  Terraform :  1 to add, 0 to change  \nMigrations:   '
  const { body, warnings } = build({ details })
  assert.match(body, /Triggered by    octocat\nInfrastructure  9d0af41\nTerraform       1 to add, 0 to change\n```/)
  assert.deepEqual(warnings, [])
})

test('message: sizes the label column by the rows shown', () => {
  const { body } = build({ details: 'Database migrations applied: ' })
  assert.match(body, /Triggered by  octocat\n```/)
})

test('message: drops a malformed detail line, with a warning', () => {
  const { body, warnings } = build({ details: 'Migrations 2 applied\n: no label\nWho: <!here>' })
  assert.match(body, /Who           &lt;!here&gt;\n```/)
  assert.doesNotMatch(body, /Migrations|no label/)
  assert.deepEqual(warnings, ['Dropped a line of details: it must be "Label: value".', 'Dropped a line of details: it must be "Label: value".'])
})

test('message: adds extra links before View run on any outcome, skipping empty URLs', () => {
  const extraLinks = 'Changelog: https://example.com/compare/v1...v2\nTerraform plan: \nA<b>: https://example.com/job/1'
  const { body, warnings } = build({ extraLinks, results: 'failure' })
  assert.match(body, /```\n<https:\/\/example\.com\/compare\/v1\.\.\.v2\|Changelog> · <https:\/\/example\.com\/job\/1\|A&lt;b&gt;> · <https:\/\/github\.com/)
  assert.deepEqual(warnings, [])
})

test('message: puts the link first, then extra links, then View run', () => {
  const { body } = build({ link: 'https://example.com/release', extraLinks: 'Changelog: https://example.com/compare' })
  assert.match(body, /```\n<https:\/\/example\.com\/release\|Open Backend> · <https:\/\/example\.com\/compare\|Changelog> · <https:\/\/github\.com\/example\/repo\/actions\/runs\/1\|View run>$/)
})

test('message: drops a malformed extra link or one Slack cannot render, with a warning', () => {
  const extraLinks = 'not a link\nBad: https://example.com/a|b\nLess: https://example.com/a<b\nMore: https://example.com/><!channel><https://example.com'
  const { body, warnings } = build({ extraLinks })
  assert.match(body, /```\n<https:\/\/github\.com\/example\/repo\/actions\/runs\/1\|View run>$/)
  assert.deepEqual(warnings, [
    'Dropped a line of extra-links: it must be "Text: URL".',
    'Dropped extra-links "Bad": it must be an http(s) URL without whitespace, |, < or >.',
    'Dropped extra-links "Less": it must be an http(s) URL without whitespace, |, < or >.',
    'Dropped extra-links "More": it must be an http(s) URL without whitespace, |, < or >.'
  ])
})

test('message: keeps backticks in a row from closing the code block', () => {
  const { body } = build({ version: '```v1```', details: 'Commit: fix ```x```' })
  assert.match(body, /Version       ˋˋˋv1ˋˋˋ\n/)
  assert.match(body, /Commit        fix ˋˋˋxˋˋˋ\n```\n/)
  assert.equal(body.split('```').length, 3)
})

test('message: shortens the table to fit Slack\'s section limit, with a warning', () => {
  const { table, links, warnings } = build({ details: `Plan: ${'x'.repeat(4000)}` })
  assert.equal(table.length, 3000)
  assert.match(table, /x…\n```$/)
  assert.equal(links, `<${RUN_URL}|View run>`)
  assert.deepEqual(warnings, ['Shortened the table to fit Slack\'s 3,000-character limit.'])
})

test('message: never cuts an escaped character or an emoji in half', () => {
  const shifts = ['', 'x', 'xx', 'xxx', 'xxxx']
  const values = [...shifts.map((shift) => shift + '&'.repeat(1000)), ...shifts.slice(0, 2).map((shift) => shift + '😀'.repeat(2000))]
  for (const value of values) {
    const { table } = build({ details: `Plan: ${value}` })
    assert.ok(table.length <= 3000)
    assert.match(table, /(&amp;|😀)…\n```$/)
  }
})

test('message: keeps the extra links when only the table is too long', () => {
  const { links, warnings } = build({ details: `Plan: ${'x'.repeat(4000)}`, extraLinks: 'Changelog: https://example.com/compare' })
  assert.equal(links, `<https://example.com/compare|Changelog> · <${RUN_URL}|View run>`)
  assert.deepEqual(warnings, ['Shortened the table to fit Slack\'s 3,000-character limit.'])
})

test('message: drops the extra links that would pass Slack\'s section limit, with a warning', () => {
  const url = `https://example.com/${'p'.repeat(80)}`
  const extraLinks = Array.from({ length: 40 }, (_, i) => `Link ${i}: ${url}`).join('\n')
  const { links, warnings } = build({ extraLinks })
  const kept = links.split('|Link ').length - 1
  assert.ok(kept > 0 && kept < 40)
  assert.match(links, new RegExp(`\\|Link ${kept - 1}> · <https://github\\.com/example/repo/actions/runs/1\\|View run>$`))
  assert.ok(links.length <= 3000)
  assert.ok(links.length + ` · <${url}|Link ${kept}>`.length > 3000)
  assert.deepEqual(warnings, [`Dropped ${40 - kept} of extra-links to fit Slack's 3,000-character limit.`])
})

const ENV = {
  'INPUT_WEBHOOK-URL': 'https://hooks.example.com/services/1',
  INPUT_APPLICATION: 'Backend',
  INPUT_VERSION: 'v1.2.3',
  INPUT_ENVIRONMENT: 'uat',
  INPUT_LINK: '',
  INPUT_RESULTS: 'success',
  GITHUB_TRIGGERING_ACTOR: 'octocat',
  GITHUB_SERVER_URL: 'https://github.com',
  GITHUB_REPOSITORY: 'example/repo',
  GITHUB_RUN_ID: '1'
}

test('main: posts the message built from the action inputs to the webhook', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('ok'))
  const timeout = t.mock.method(AbortSignal, 'timeout')
  await main(ENV)
  assert.equal(fetch.mock.callCount(), 1)
  const [url, options] = fetch.mock.calls[0].arguments
  assert.equal(url, 'https://hooks.example.com/services/1')
  assert.equal(options.method, 'POST')
  assert.equal(options.headers['Content-Type'], 'application/json')
  assert.deepEqual(timeout.mock.calls[0].arguments, [30000])
  assert.equal(options.signal, timeout.mock.calls[0].result)
  const payload = JSON.parse(options.body)
  assert.equal(payload.text, '[UAT] Success: Backend v1.2.3')
  assert.match(payload.blocks[0].text.text, /Triggered by  octocat\n```$/)
  assert.equal(payload.blocks[1].text.text, '<https://github.com/example/repo/actions/runs/1|View run>')
})

test('main: rejects when Slack answers with an error', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('invalid_blocks', { status: 400 }))
  await assert.rejects(main(ENV), /Slack answered 400: invalid_blocks/)
})

test('main: passes the optional inputs to the message', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('ok'))
  await main({
    ...ENV,
    'INPUT_PREVIOUS-VERSION': 'v1.2.2',
    INPUT_DETAILS: 'Migrations: 2 applied',
    'INPUT_EXTRA-LINKS': 'Changelog: https://example.com/compare'
  })
  const text = JSON.parse(fetch.mock.calls[0].arguments[1].body).blocks.map((block) => block.text.text).join('\n')
  assert.match(text, /Version       v1\.2\.2 → v1\.2\.3\n/)
  assert.match(text, /Migrations    2 applied\n/)
  assert.match(text, /<https:\/\/example\.com\/compare\|Changelog> · /)
})

test('notify.js: fails the step with an error annotation when the post fails', () => {
  const run = spawnSync(process.execPath, [path.join(__dirname, 'notify.js')], {
    env: { ...ENV, 'INPUT_WEBHOOK-URL': 'http://127.0.0.1:1' },
    encoding: 'utf8'
  })
  assert.equal(run.status, 1)
  assert.match(run.stdout, /^::error::fetch failed: \S/m)
})
