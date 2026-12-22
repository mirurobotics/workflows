import assert from "node:assert/strict";
import test from "node:test";

import { findAlwaysHuman } from "./paths.js";

test("each area matches its paths", () => {
  const areas = {
    "CI and GitHub settings": [
      ".github/workflows/ci.yml",
      ".github/CODEOWNERS",
      "lint/action.yml",
    ],
    "agent and lint rules": [
      "CLAUDE.md",
      "docs/AGENTS.md",
      ".claude/settings.json",
      ".golangci.yml",
      "gotools.yaml",
      "spectools.yaml",
      "eslint.config.mjs",
      ".eslintrc.json",
      ".yamllint.yml",
      "clippy.toml",
      ".clippy.toml",
      "rustfmt.toml",
      ".rustfmt.toml",
      ".redocly.yaml",
    ],
    "database schema": ["tools/db/seed.sql", "tools/db/migrations/1.go"],
    infrastructure: ["deploy/main.tf", "build/Dockerfile.api"],
    "access and secrets": [
      "src/auth.ts",
      "src/oauth/a.ts",
      "src/app/(authn)/page.tsx",
      "internal/authz/scopes/a.go",
      "src/authentication/a.ts",
      "src/authorization/a.ts",
      "src/sso/a.ts",
      "src/workos.ts",
      "src/Permission.go",
      "src/permissions/a.go",
      "src/invite.go",
      "src/invites.ts",
      "src/inbound_invites/a.go",
      "src/secret.go",
      "src/secrets/a.go",
      "src/scrts/a.go",
      "daemon/src/crypt/rsa.rs",
      "src/provisioning/a.rs",
    ],
    money: [
      "internal/billing/plan.go",
      "src/components/Billing.tsx",
      "src/invoice.go",
      "src/invoices/a.go",
      "src/stripe.ts",
    ],
  };
  for (const [area, names] of Object.entries(areas)) {
    for (const name of names)
      assert.deepEqual(findAlwaysHuman([{ filename: name }]), { area, name });
  }
});

test("a file moved out of an area still matches", () => {
  const file = { filename: "src/a.go", previous_filename: "src/authn/a.go" };
  assert.deepEqual(findAlwaysHuman([file]), {
    area: "access and secrets",
    name: "src/authn/a.go",
  });
});

test("other paths match nothing", () => {
  const files = [
    "src/author.ts",
    "src/components/List.tsx",
    "docs/github.md",
    "internal/transaction.yml",
  ].map((filename) => ({ filename }));
  assert.equal(findAlwaysHuman(files), null);
});
