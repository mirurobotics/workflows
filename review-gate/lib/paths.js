const ALWAYS_HUMAN = [
  { area: 'CI and GitHub settings', pattern: /^\.github\/|(^|\/)action\.ya?ml$/ },
  { area: 'agent and lint rules', pattern: /(^|\/)(CLAUDE|AGENTS)\.md$|(^|\/)\.claude\/|(^|\/)(\.golangci|gotools|eslint\.config|\.eslintrc)[^/]*$/ },
  { area: 'database schema', pattern: /\.sql$|(^|\/)migrations\// },
  { area: 'infrastructure', pattern: /\.tf(vars)?$|(^|\/)Dockerfile[^/]*$/ },
  { area: 'access and secrets', pattern: /(^|\/)\(?(auth|authn|authz|sso|workos|permissions|invites|inbound_invites|secrets?|scrts|crypt|provisioning)\)?[-/._]/ },
  { area: 'money', pattern: /(^|\/)(billing|invoices?|stripe)[-/._]/ }
]

function findAlwaysHuman (files) {
  const names = files.flatMap((file) => [file.filename, file.previous_filename].filter(Boolean))
  for (const { area, pattern } of ALWAYS_HUMAN) {
    const name = names.find((candidate) => pattern.test(candidate))
    if (name) return { area, name }
  }
  return null
}

export { findAlwaysHuman }
