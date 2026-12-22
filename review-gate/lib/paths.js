const ALWAYS_HUMAN = [
  { area: 'CI and GitHub settings', pattern: /^\.github\/|(^|\/)action\.ya?ml$/ },
  { area: 'agent and lint rules', pattern: /(^|\/)(CLAUDE|AGENTS)\.md$|(^|\/)\.claude\/|(^|\/)(\.golangci|gotools|spectools|eslint\.config|\.eslintrc|\.yamllint|\.?clippy|\.?rustfmt|\.redocly)[^/]*$/ },
  { area: 'review and check scripts', pattern: /^(ai-review|review-gate|pr-metadata|surface-lint|codeql-gate)\/|^release-summary\/prompt\.md$/ },
  { area: 'database schema', pattern: /\.sql$|(^|\/)migrations\// },
  { area: 'infrastructure', pattern: /\.tf(vars)?$|(^|\/)Dockerfile[^/]*$/ },
  { area: 'access and secrets', pattern: /(^|\/)\(?(o?auth|authn|authz|authentication|authorization|sso|workos|permissions?|(inbound_)?invites?|secrets?|scrts|crypt|provisioning)\)?[-/._]/i },
  { area: 'money', pattern: /(^|\/)(billing|invoices?|stripe)[-/._]/i }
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
