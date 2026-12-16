const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const http = require('node:http')
const { once } = require('node:events')
const path = require('node:path')
const { message, main } = require('./notify.js')

const RUN_URL = 'https://github.com/example/repo/actions/runs/1'

const cell = (...elements) => ({ type: 'rich_text', elements: [{ type: 'rich_text_section', elements }] })
const text = (value) => ({ type: 'text', text: value })
const link = (url, value) => ({ type: 'link', url, text: value })
const row = (label, ...values) => [cell({ type: 'text', text: label, style: { bold: true } }), cell(...values)]
const ROWS = [
  row('Outcome', text('✅ Success')),
  row('Version', text('v1.2.3')),
  row('Environment', text('Staging')),
  row('Triggered by', text('octocat'))
]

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
    warn: (warning) => warnings.push(warning),
    ...overrides
  })
  const [header, table, links] = payload.blocks
  return { payload, header: header.text.text, table, links: links.text.text, warnings }
}

test('message: shows the application, the rows in a table and a link to the run', () => {
  const { payload, warnings } = build()
  assert.deepEqual(payload, {
    text: '[Staging] Success: Backend v1.2.3',
    unfurl_links: false,
    unfurl_media: false,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', verbatim: true, text: '*Backend*' } },
      { type: 'table', column_settings: [{ is_wrapped: false }, { is_wrapped: true }], rows: ROWS },
      { type: 'section', text: { type: 'mrkdwn', verbatim: true, text: `<${RUN_URL}|View run>` } }
    ]
  })
  assert.deepEqual(warnings, [])
})

test('message: leaves out empty rows', () => {
  const { payload, table } = build({ version: '', environment: '' })
  assert.equal(payload.text, 'Success: Backend')
  assert.deepEqual(table.rows, [ROWS[0], ROWS[3]])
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
    assert.deepEqual(build({ results }).table.rows[0], row('Outcome', text(status)))
  }
})

test('message: shows the link only on success', () => {
  const link = 'https://example.com/release'
  assert.equal(build({ link }).links, `<https://example.com/release|Open Backend> · <${RUN_URL}|View run>`)
  for (const results of ['failure', 'success cancelled', 'success skipped']) {
    assert.equal(build({ link, results }).links, `<${RUN_URL}|View run>`)
  }
})

test('message: drops a link Slack cannot render, with a warning', () => {
  for (const link of ['https://example.com/a|b', 'https://example.com/a b', 'https://example.com/a<b', 'https://example.com/a>b', 'ftp://example.com']) {
    const { links, warnings } = build({ link })
    assert.equal(links, `<${RUN_URL}|View run>`)
    assert.deepEqual(warnings, ['Dropped link: it must be an http(s) URL without whitespace, |, < or >.'])
  }
})

test('message: escapes the mrkdwn inputs so they cannot ping or fake a link', () => {
  const { payload, header } = build({ application: '<!channel> & co', version: '<https://example.com|v1>' })
  assert.equal(payload.text, '[Staging] Success: &lt;!channel&gt; &amp; co &lt;https://example.com|v1&gt;')
  assert.equal(header, '*&lt;!channel&gt; &amp; co*')
  const { links } = build({ application: '<!channel> & co', link: 'https://example.com/release' })
  assert.equal(links, `<https://example.com/release|Open &lt;!channel&gt; &amp; co> · <${RUN_URL}|View run>`)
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
  assert.deepEqual(build({ previousVersion: 'v1.2.1' }).table.rows[1], row('Version', text('v1.2.1 → v1.2.3')))
  assert.deepEqual(build({ previousVersion: 'v1.2.3' }).table.rows[1], row('Version', text('v1.2.3')))
  assert.deepEqual(build({ previousVersion: 'v1.2.1', version: '' }).table.rows, [ROWS[0], ROWS[2], ROWS[3]])
})

test('message: compares versions by their link text', () => {
  const { table } = build({ previousVersion: 'v1.2.3', version: '[v1.2.3](https://example.com/v1.2.3)' })
  assert.deepEqual(table.rows[1], row('Version', link('https://example.com/v1.2.3', 'v1.2.3')))
})

test('message: adds detail rows after the others', () => {
  const details = 'Infrastructure: 9d0af41\n\n  Terraform :  1 to add, 0 to change  \nMigrations:   '
  const { table, warnings } = build({ details })
  assert.deepEqual(table.rows, [...ROWS, row('Infrastructure', text('9d0af41')), row('Terraform', text('1 to add, 0 to change'))])
  assert.deepEqual(warnings, [])
})

test('message: drops a malformed detail line, with a warning', () => {
  const { table, warnings } = build({ details: 'Migrations 2 applied\n: no label\nWho: octocat' })
  assert.deepEqual(table.rows, [...ROWS, row('Who', text('octocat'))])
  assert.deepEqual(warnings, ['Dropped a line of details: it must be "Label: value".', 'Dropped a line of details: it must be "Label: value".'])
})

test('message: keeps table values as plain text, without mrkdwn escaping', () => {
  const { table } = build({ version: '<https://example.com|v1> & `v2`', details: 'Who: <!here>' })
  assert.deepEqual(table.rows, [
    ROWS[0],
    row('Version', text('<https://example.com|v1> & `v2`')),
    ROWS[2],
    ROWS[3],
    row('Who', text('<!here>'))
  ])
})

test('message: links each [text](url) in a value, keeping the text around it', () => {
  const { table, warnings } = build({
    previousVersion: '[v1.2.2](https://example.com/v1.2.2)',
    version: '[v1.2.3](https://example.com/v1.2.3)',
    details: 'Commits: [a1](https://example.com/a1)[b2](https://example.com/b2), see [all](https://example.com/all) for more'
  })
  assert.deepEqual(table.rows, [
    ROWS[0],
    row('Version', link('https://example.com/v1.2.2', 'v1.2.2'), text(' → '), link('https://example.com/v1.2.3', 'v1.2.3')),
    ROWS[2],
    ROWS[3],
    row('Commits', link('https://example.com/a1', 'a1'), link('https://example.com/b2', 'b2'), text(', see '), link('https://example.com/all', 'all'), text(' for more'))
  ])
  assert.deepEqual(warnings, [])
})

test('message: shows a link Slack cannot render as its text, with a warning', () => {
  const { table, warnings } = build({
    version: '[v1.2.3](https://example.com/a b)',
    details: 'Plan: [plan](https://example.com/a|b) or [log](ftp://example.com)'
  })
  assert.deepEqual(table.rows, [
    ROWS[0],
    row('Version', text('v1.2.3')),
    ROWS[2],
    ROWS[3],
    row('Plan', text('plan'), text(' or '), text('log'))
  ])
  assert.deepEqual(warnings, [
    'Dropped the Version link "v1.2.3": it must be an http(s) URL without whitespace, |, < or >.',
    'Dropped the Plan link "plan": it must be an http(s) URL without whitespace, |, < or >.',
    'Dropped the Plan link "log": it must be an http(s) URL without whitespace, |, < or >.'
  ])
})

test('message: shows a link with an empty URL as its text, without a warning', () => {
  const { table, warnings } = build({ details: 'Plan: [plan]() pending' })
  assert.deepEqual(table.rows, [...ROWS, row('Plan', text('plan'), text(' pending'))])
  assert.deepEqual(warnings, [])
})

test('message: keeps brackets that do not form a link as text', () => {
  const value = '[draft] (pending) [](https://example.com) [open](https://example.com'
  const { table, warnings } = build({ details: `Plan: ${value}` })
  assert.deepEqual(table.rows, [...ROWS, row('Plan', text(value))])
  assert.deepEqual(warnings, [])
})

test('message: shows only the link text of the version in the fallback text', () => {
  const version = 'release [v1.2.3](https://example.com/v1.2.3) with [notes](https://example.com/a|b) and [log]()'
  assert.equal(build({ version }).payload.text, '[Staging] Success: Backend release v1.2.3 with notes and log')
})

test('message: shortens the table to Slack\'s 10,000-character limit and drops the rows past it, with a warning', () => {
  const room = 10000 - 'OutcomeVersionEnvironmentTriggered byPlan'.length - '✅ Successv1.2.3Stagingoctocat'.length
  const { table, warnings } = build({ details: `Plan: ${'x'.repeat(room + 50)}\nAfter: kept out` })
  assert.deepEqual(table.rows, [...ROWS, row('Plan', text('x'.repeat(room - 1) + '…'))])
  assert.deepEqual(warnings, ['Shortened the table to fit Slack\'s 10,000-character limit.'])
})

test('message: warns when a label uses up the room left and drops its row', () => {
  const room = 10000 - 'OutcomeVersionEnvironmentTriggered byPlan'.length - '✅ Successv1.2.3Stagingoctocat'.length
  const { table, warnings } = build({ details: `Plan: ${'x'.repeat(room - 'After'.length)}\nAfter: kept out` })
  assert.deepEqual(table.rows, [...ROWS, row('Plan', text('x'.repeat(room - 'After'.length)))])
  assert.deepEqual(warnings, ['Shortened the table to fit Slack\'s 10,000-character limit.'])
})

test('message: never cuts an emoji in half when shortening the table', () => {
  const room = 10000 - 'OutcomeVersionEnvironmentTriggered byPlan'.length - '✅ Successv1.2.3Stagingoctocat'.length
  const { table } = build({ details: `Plan: ${'x'.repeat(room - 2)}😀😀` })
  assert.deepEqual(table.rows.at(-1), row('Plan', text('x'.repeat(room - 2) + '…')))
})

test('message: drops the rows past Slack\'s 100-row limit, with a warning', () => {
  const details = Array.from({ length: 100 }, (_, i) => `Row ${i}: ${i}`).join('\n')
  const { table, warnings } = build({ details })
  assert.equal(table.rows.length, 100)
  assert.deepEqual(table.rows.at(-1), row('Row 95', text('95')))
  assert.deepEqual(warnings, ['Dropped 4 rows to fit Slack\'s 100-row limit.'])
})

test('message: adds extra links before View run on any outcome, skipping empty URLs', () => {
  const extraLinks = 'Changelog: https://example.com/compare/v1...v2\nTerraform plan: \nA<b>: https://example.com/job/1'
  const { links, warnings } = build({ extraLinks, results: 'failure' })
  assert.equal(links, `<https://example.com/compare/v1...v2|Changelog> · <https://example.com/job/1|A&lt;b&gt;> · <${RUN_URL}|View run>`)
  assert.deepEqual(warnings, [])
})

test('message: puts the link first, then extra links, then View run', () => {
  const { links } = build({ link: 'https://example.com/release', extraLinks: 'Changelog: https://example.com/compare' })
  assert.equal(links, '<https://example.com/release|Open Backend> · <https://example.com/compare|Changelog> · <https://github.com/example/repo/actions/runs/1|View run>')
})

test('message: drops a malformed extra link or one Slack cannot render, with a warning', () => {
  const extraLinks = 'not a link\nBad: https://example.com/a|b\nLess: https://example.com/a<b\nMore: https://example.com/><!channel><https://example.com'
  const { links, warnings } = build({ extraLinks })
  assert.equal(links, '<https://github.com/example/repo/actions/runs/1|View run>')
  assert.deepEqual(warnings, [
    'Dropped a line of extra-links: it must be "Text: URL".',
    'Dropped extra-links "Bad": it must be an http(s) URL without whitespace, |, < or >.',
    'Dropped extra-links "Less": it must be an http(s) URL without whitespace, |, < or >.',
    'Dropped extra-links "More": it must be an http(s) URL without whitespace, |, < or >.'
  ])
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
  assert.deepEqual(payload.blocks[1].rows, [ROWS[0], ROWS[1], row('Environment', text('UAT')), ROWS[3]])
  assert.equal(payload.blocks[2].text.text, '<https://github.com/example/repo/actions/runs/1|View run>')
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
  const { blocks } = JSON.parse(fetch.mock.calls[0].arguments[1].body)
  assert.deepEqual(blocks[1].rows, [
    ROWS[0],
    row('Version', text('v1.2.2 → v1.2.3')),
    row('Environment', text('UAT')),
    ROWS[3],
    row('Migrations', text('2 applied'))
  ])
  assert.equal(blocks[2].text.text, '<https://example.com/compare|Changelog> · <https://github.com/example/repo/actions/runs/1|View run>')
})

test('main: encodes line breaks and percent signs in warnings so they cannot start a workflow command', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('ok'))
  const log = t.mock.method(console, 'log', () => {})
  await main({ ...ENV, INPUT_VERSION: '[v1\r::error::x\n100%](ftp://x)' })
  assert.deepEqual(log.mock.calls.map((call) => call.arguments), [[
    '::warning::Dropped the Version link "v1%0D::error::x%0A100%25": it must be an http(s) URL without whitespace, |, < or >.'
  ]])
})

test('notify.js: fails the step with an error annotation when the post fails', () => {
  const run = spawnSync(process.execPath, [path.join(__dirname, 'notify.js')], {
    env: { ...ENV, 'INPUT_WEBHOOK-URL': 'http://127.0.0.1:1' },
    encoding: 'utf8'
  })
  assert.equal(run.status, 1)
  assert.match(run.stdout, /^::error::fetch failed: \S/m)
})

test('notify.js: encodes line breaks and percent signs in the error annotation', async (t) => {
  const server = http.createServer((request, response) => {
    response.writeHead(400)
    response.end('bad\n::error::x 100%')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const run = spawn(process.execPath, [path.join(__dirname, 'notify.js')], {
    env: { ...ENV, 'INPUT_WEBHOOK-URL': `http://127.0.0.1:${server.address().port}` }
  })
  let stdout = ''
  run.stdout.on('data', (chunk) => { stdout += chunk })
  const [status] = await once(run, 'close')
  assert.equal(status, 1)
  assert.equal(stdout, '::error::Slack answered 400: bad%0A::error::x 100%25\n')
})
