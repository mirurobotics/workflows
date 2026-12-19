const MARKER = /<!--\s*pr-wakeup: (\w+) ([0-9a-f]{40})\s*-->/g
const API_TIMEOUT_MS = 30000
const TAPPER = 'github-actions[bot]'
const MERGEABLE_DELAYS_MS = [5000, 10000, 15000, 20000, 25000, 30000]

const MESSAGES = {
  conflict: (base) => `This branch has merge conflicts with \`${base}\`. Merge \`${base}\` into it and resolve them; don't rebase or force-push.`,
  behind: (base) => `\`${base}\` has moved on and this branch is behind it. Merge \`${base}\` into it so CI runs against the latest code.`
}

function marker (blocker, sha) {
  return `<!-- pr-wakeup: ${blocker} ${sha} -->`
}

function tapped (comments, blocker, sha) {
  return comments.some((comment) => comment.user?.login === TAPPER && [...(comment.body || '').matchAll(MARKER)].some(([, b, s]) => b === blocker && s === sha))
}

function blockerOf (pr, wakeWhenBehind) {
  if (pr.mergeable === false || pr.mergeable_state === 'dirty') return 'conflict'
  if (wakeWhenBehind && pr.mergeable_state === 'behind') return 'behind'
  return null
}

function targeted (pr, prefix, repoFullName) {
  return pr.head.ref.startsWith(prefix) && pr.head.repo?.full_name === repoFullName && pr.user.type !== 'Bot'
}

async function settleAll ({ github, context, numbers, sleep }) {
  const request = { signal: AbortSignal.timeout(API_TIMEOUT_MS) }
  const get = async (number) => (await github.rest.pulls.get({ ...context.repo, pull_number: number, request })).data
  const prs = new Map()
  for (const number of numbers) prs.set(number, await get(number))
  for (const delay of MERGEABLE_DELAYS_MS) {
    const pending = [...prs.values()].filter((pr) => pr.mergeable === null)
    if (!pending.length) break
    await sleep(delay)
    for (const pr of pending) prs.set(pr.number, await get(pr.number))
  }
  return numbers.map((number) => prs.get(number))
}

async function wake ({ github, context, core, prefix, wakeWhenBehind, dryRun, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const base = context.ref.replace(/^refs\/heads\//, '')
  const repoFullName = `${context.repo.owner}/${context.repo.repo}`
  const open = await github.paginate(github.rest.pulls.list, { ...context.repo, state: 'open', base, per_page: 100 })
  const rows = []
  const numbers = open.filter((pr) => targeted(pr, prefix, repoFullName)).map((pr) => pr.number)
  for (const pr of await settleAll({ github, context, numbers, sleep })) {
    if (pr.mergeable === null) {
      rows.push([`#${pr.number}`, 'unknown', 'GitHub has not worked out mergeability yet'])
      continue
    }
    const blocker = blockerOf(pr, wakeWhenBehind)
    if (!blocker) continue
    const sha = pr.head.sha
    const comments = await github.paginate(github.rest.issues.listComments, { ...context.repo, issue_number: pr.number, per_page: 100 })
    if (tapped(comments, blocker, sha)) {
      rows.push([`#${pr.number}`, blocker, 'already woken for this head'])
      continue
    }
    if (dryRun) {
      rows.push([`#${pr.number}`, blocker, 'would wake (dry run)'])
      continue
    }
    await github.rest.issues.createComment({ ...context.repo, issue_number: pr.number, body: `${marker(blocker, sha)}\n${MESSAGES[blocker](base)}` })
    rows.push([`#${pr.number}`, blocker, 'woken'])
  }
  const unknown = rows.filter(([, blocker]) => blocker === 'unknown').map(([number]) => number)
  core.info(rows.length ? rows.map((row) => row.join(' ')).join('\n') : `No open ${prefix}* PR against ${base} needs waking.`)
  if (core.summary) {
    await core.summary.addHeading('PR wake-up', 3).addTable([[{ data: 'PR', header: true }, { data: 'Blocker', header: true }, { data: 'Result', header: true }], ...rows]).write()
  }
  if (unknown.length) core.setFailed(`GitHub hadn't worked out mergeability for ${unknown.join(', ')} in time. Re-run this job to check them again.`)
  return rows
}

module.exports = { blockerOf, marker, tapped, targeted, wake }
