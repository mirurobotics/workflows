const test = require('node:test')
const assert = require('node:assert/strict')
const { message, main } = require('./notify.js')

const RUN_URL = 'https://github.com/example/repo/actions/runs/1'

function build (overrides = {}) {
  const warnings = []
  const payload = message({
    application: 'Backend',
    version: 'v1.2.3',
    environment: 'staging',
    link: '',
    results: 'success success',
    actor: 'octocat',
    runUrl: RUN_URL,
    warn: (text) => warnings.push(text),
    ...overrides
  })
  return { payload, body: payload.blocks[0].text.text, warnings }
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
  assert.equal(payload.blocks[0].text.verbatim, true)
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
  for (const link of ['https://example.com/a|b', 'https://example.com/a b', 'ftp://example.com']) {
    const { body, warnings } = build({ link })
    assert.doesNotMatch(body, /Open Backend/)
    assert.equal(warnings.length, 1)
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
  await main(ENV)
  assert.equal(fetch.mock.callCount(), 1)
  const [url, options] = fetch.mock.calls[0].arguments
  assert.equal(url, 'https://hooks.example.com/services/1')
  assert.equal(options.method, 'POST')
  assert.equal(options.headers['Content-Type'], 'application/json')
  assert.ok(options.signal instanceof AbortSignal)
  const payload = JSON.parse(options.body)
  assert.equal(payload.text, '[UAT] Success: Backend v1.2.3')
  assert.match(payload.blocks[0].text.text, /Triggered by  octocat\n```\n<https:\/\/github\.com\/example\/repo\/actions\/runs\/1\|View run>$/)
})

test('main: rejects when Slack answers with an error', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('invalid_blocks', { status: 400 }))
  await assert.rejects(main(ENV), /Slack answered 400: invalid_blocks/)
})
