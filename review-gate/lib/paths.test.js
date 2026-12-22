import assert from 'node:assert/strict'
import test from 'node:test'

import { findAlwaysHuman } from './paths.js'

test('each area matches its paths', () => {
  const areas = {
    'CI and GitHub settings': ['.github/workflows/ci.yml', '.github/CODEOWNERS', 'lint/action.yml'],
    'agent and lint rules': ['CLAUDE.md', 'docs/AGENTS.md', '.claude/settings.json', '.golangci.yml', 'gotools.yaml', 'eslint.config.mjs'],
    'database schema': ['tools/db/seed.sql', 'tools/db/migrations/1.go'],
    infrastructure: ['deploy/main.tf', 'build/Dockerfile.api'],
    'access and secrets': ['internal/authz/scopes/a.go', 'src/app/(authn)/page.tsx', 'src/invites.ts', 'daemon/src/crypt/rsa.rs'],
    money: ['internal/billing/plan.go', 'src/stripe.ts']
  }
  for (const [area, names] of Object.entries(areas)) {
    for (const name of names) assert.deepEqual(findAlwaysHuman([{ filename: name }]), { area, name })
  }
})

test('a file moved out of an area still matches', () => {
  assert.deepEqual(
    findAlwaysHuman([{ filename: 'src/a.go', previous_filename: 'src/authn/a.go' }]),
    { area: 'access and secrets', name: 'src/authn/a.go' }
  )
})

test('other paths match nothing', () => {
  const files = ['src/author.ts', 'src/components/List.tsx', 'docs/github.md', 'internal/transaction.yml'].map((filename) => ({ filename }))
  assert.equal(findAlwaysHuman(files), null)
})
