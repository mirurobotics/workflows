const ENVIRONMENTS = { production: 'Production', staging: 'Staging', uat: 'UAT' }
// Slack link syntax can't be escaped, so drop a URL containing its delimiters rather than lose the post.
const SLACK_URL = /^https?:\/\/[^\s|<>]+$/
const POST_TIMEOUT_MS = 30000
const SECTION_LIMIT = 3000
const PAIR = /^\s*([^:]*[^:\s])\s*:\s*(.*?)\s*$/

function outcome (results) {
  // Unicode emoji, since shortcodes don't render in a code block.
  if (results.includes('failure')) return { status: 'Failed', emoji: '❌' }
  if (results.includes('cancelled')) return { status: 'Cancelled', emoji: '⚠️' }
  // A skipped result means the change didn't fully run.
  if (results.every((result) => result === 'success')) return { status: 'Success', emoji: '✅' }
  return { status: 'Skipped', emoji: '⏭️' }
}

function pairs ({ text, input, format, warn }) {
  return text.split('\n').filter((line) => line.trim() !== '').flatMap((line) => {
    const match = PAIR.exec(line)
    if (match) return [match.slice(1)]
    warn(`Dropped a line of ${input}: it must be "${format}".`)
    return []
  })
}

function slackUrl ({ url, name, warn }) {
  if (url === '' || SLACK_URL.test(url)) return url
  warn(`Dropped ${name}: it must be an http(s) URL without whitespace, |, < or >.`)
  return ''
}

function slackLinks (text, warn) {
  return pairs({ text, input: 'extra-links', format: 'Text: URL', warn })
    .map(([linkText, url]) => [linkText, slackUrl({ url, name: `extra-links "${linkText}"`, warn })])
    .filter(([, url]) => url !== '')
}

function fit ({ text, room, warn }) {
  if (text.length <= room) return text
  warn(`Shortened the table to fit Slack's ${SECTION_LIMIT.toLocaleString('en-US')}-character limit.`)
  return text.slice(0, Math.max(room - 1, 0)).replace(/[\uD800-\uDBFF]$/, '').replace(/&[a-z]*$/, '') + '…'
}

function escape (text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function message ({ application, version, previousVersion, environment, link, details, extraLinks, results, actor, runUrl, warn }) {
  const resultList = results.split(/\s+/).filter(Boolean)
  // GitHub doesn't enforce required inputs on JavaScript actions.
  if (!application || resultList.length === 0) throw new Error('The application and results inputs are required.')
  if (environment !== '' && !Object.hasOwn(ENVIRONMENTS, environment)) {
    throw new Error('The environment input must be production, staging, uat or empty.')
  }
  const environmentName = ENVIRONMENTS[environment] || ''
  const { status, emoji } = outcome(resultList)
  // A failed change may not have published what the link points to.
  const shownLink = slackUrl({ url: status === 'Success' ? link : '', name: 'link', warn })
  // A code block keeps the values aligned, two spaces past the longest label.
  const rows = [
    ['Outcome', `${emoji} ${status}`],
    ['Version', previousVersion && version && previousVersion !== version ? `${previousVersion} → ${version}` : version],
    ['Environment', environmentName],
    ['Triggered by', actor],
    ...pairs({ text: details, input: 'details', format: 'Label: value', warn })
  ].filter(([, value]) => value !== '')
  const width = Math.max(...rows.map(([label]) => label.length)) + 2
  const table = rows.map(([label, value]) => label.padEnd(width) + value).join('\n').replace(/`/g, 'ˋ')
  const head = `*${escape(application)}*\n\`\`\`\n`
  const tailOf = (links) => '\n```\n' + [
    shownLink && `<${shownLink}|Open ${escape(application)}>`,
    ...links,
    `<${runUrl}|View run>`
  ].filter(Boolean).join(' · ')
  const extras = slackLinks(extraLinks, warn).map(([text, url]) => `<${url}|${escape(text)}>`)
  const shownTable = escape(table)
  const tableShare = Math.min(shownTable.length, SECTION_LIMIT / 2)
  const keptExtras = extras.filter((_, i) => head.length + tableShare + tailOf(extras.slice(0, i + 1)).length <= SECTION_LIMIT)
  if (keptExtras.length < extras.length) {
    warn(`Dropped ${extras.length - keptExtras.length} of extra-links to fit Slack's ${SECTION_LIMIT.toLocaleString('en-US')}-character limit.`)
  }
  const tail = tailOf(keptExtras)
  // Escape Slack's control characters and turn off mention parsing so an input can't ping or fake a link.
  return {
    text: escape([environmentName && `[${environmentName}]`, `${status}:`, application, version].filter(Boolean).join(' ')),
    // No link previews, so each post stays one compact block.
    unfurl_links: false,
    unfurl_media: false,
    blocks: [{
      type: 'section',
      text: { type: 'mrkdwn', verbatim: true, text: `${head}${fit({ text: shownTable, room: SECTION_LIMIT - head.length - tail.length, warn })}${tail}` }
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
    previousVersion: input('previous-version'),
    environment: input('environment'),
    link: input('link'),
    details: input('details'),
    extraLinks: input('extra-links'),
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
