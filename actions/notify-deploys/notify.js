const ENVIRONMENTS = { production: 'Production', staging: 'Staging', uat: 'UAT' }
// Slack link syntax can't be escaped, so drop a URL containing its delimiters rather than lose the post.
const SLACK_URL = /^https?:\/\/[^\s|<>]+$/
const POST_TIMEOUT_MS = 30000

function outcome (results) {
  // Unicode emoji, since shortcodes don't render in a code block.
  if (results.includes('failure')) return { status: 'Failed', emoji: '❌' }
  if (results.includes('cancelled')) return { status: 'Cancelled', emoji: '⚠️' }
  // A skipped result means the change didn't fully run.
  if (results.every((result) => result === 'success')) return { status: 'Success', emoji: '✅' }
  return { status: 'Skipped', emoji: '⏭️' }
}

function escape (text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function message ({ application, version, environment, link, results, actor, runUrl, warn }) {
  const resultList = results.split(/\s+/).filter(Boolean)
  // GitHub doesn't enforce required inputs on JavaScript actions.
  if (!application || resultList.length === 0) throw new Error('The application and results inputs are required.')
  if (environment !== '' && !Object.hasOwn(ENVIRONMENTS, environment)) {
    throw new Error('The environment input must be production, staging, uat or empty.')
  }
  const environmentName = ENVIRONMENTS[environment] || ''
  const { status, emoji } = outcome(resultList)
  // A failed change may not have published what the link points to.
  let shownLink = status === 'Success' ? link : ''
  if (shownLink && !SLACK_URL.test(shownLink)) {
    warn('Dropped link: it must be an http(s) URL without whitespace, |, < or >.')
    shownLink = ''
  }
  // A code block keeps the values aligned, two spaces past the longest label.
  const rows = [
    ['Outcome', `${emoji} ${status}`],
    ['Version', version],
    ['Environment', environmentName],
    ['Triggered by', actor]
  ]
  const width = Math.max(...rows.map(([label]) => label.length)) + 2
  const table = rows.filter(([, value]) => value !== '').map(([label, value]) => label.padEnd(width) + value).join('\n')
  const links = [shownLink && `<${shownLink}|Open ${escape(application)}>`, `<${runUrl}|View run>`].filter(Boolean).join(' · ')
  // Escape Slack's control characters and turn off mention parsing so an input can't ping or fake a link.
  return {
    text: escape([environmentName && `[${environmentName}]`, `${status}:`, application, version].filter(Boolean).join(' ')),
    // No link previews, so each post stays one compact block.
    unfurl_links: false,
    unfurl_media: false,
    blocks: [{
      type: 'section',
      text: { type: 'mrkdwn', verbatim: true, text: `*${escape(application)}*\n\`\`\`\n${escape(table)}\n\`\`\`\n${links}` }
    }]
  }
}

async function post (webhookUrl, payload) {
  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(POST_TIMEOUT_MS)
  })
  if (!response.ok) throw new Error(`Slack answered ${response.status}: ${await response.text()}`)
}

async function main (env) {
  const input = (name) => env[`INPUT_${name.toUpperCase()}`] || ''
  const payload = message({
    application: input('application'),
    version: input('version'),
    environment: input('environment'),
    link: input('link'),
    results: input('results'),
    actor: env.GITHUB_TRIGGERING_ACTOR || '',
    runUrl: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
    warn: (text) => console.log(`::warning::${text}`)
  })
  await post(input('webhook-url'), payload)
}

if (require.main === module) {
  main(process.env).catch((err) => {
    console.log(`::error::${err.cause ? `${err.message}: ${err.cause.message || err.cause.code}` : err.message}`)
    process.exitCode = 1
  })
}

module.exports = { message, main }
