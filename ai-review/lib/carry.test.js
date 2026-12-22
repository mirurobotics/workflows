import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { didCarry } from "./carry.js";
import { carriedBody } from "./record.js";

const URL = "https://github.com/o/r/actions/runs/1";
const BOT = { login: "github-actions[bot]" };
const APPROVED = {
  context: "ai-review",
  state: "success",
  creator: BOT,
  created_at: "2026-01-02T00:00:00Z",
};

const lines = (over = {}) =>
  Array.from({ length: 20 }, (_, i) => over[i] ?? `line ${i}`).join("\n") +
  "\n";
const summaryBody = (sha) =>
  `### AI review: approve for \`${sha.slice(0, 7)}\`\n\nFine.\n<!-- ai-review sha=${sha} -->`;

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "carry-"));
  const run = (...args) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  const commit = (files) => {
    for (const [file, content] of Object.entries(files))
      fs.writeFileSync(path.join(dir, file), content);
    run("add", "-A");
    run("commit", "-qm", "change");
    return run("rev-parse", "HEAD");
  };
  const gitlink = (sha) => {
    run("update-index", "--add", "--cacheinfo", `160000,${sha},sub`);
    run("commit", "-qm", "gitlink");
    return run("rev-parse", "HEAD");
  };
  const merge = (branch) => {
    run("merge", "-q", "--no-edit", "--no-ff", branch);
    return run("rev-parse", "HEAD");
  };
  run("init", "-q", "-b", "main");
  run("config", "user.email", "t@example.com");
  run("config", "user.name", "T");
  commit({ "pr.txt": lines(), "main.txt": "old\n" });
  run("checkout", "-qb", "pr");
  const revertingMerge = (branch, files) => {
    run("merge", "-q", "--no-commit", "--no-ff", branch);
    return commit(files);
  };
  return {
    run,
    commit,
    gitlink,
    merge,
    revertingMerge,
    git: async (args) => run(...args),
  };
}

function mergedMain(mainFiles = { "main.txt": "new\n" }) {
  const { run, commit, merge, git } = repo();
  const reviewed = commit({ "pr.txt": lines({ 0: "pr" }) });
  run("checkout", "-q", "main");
  const base = commit(mainFiles);
  run("checkout", "-q", "pr");
  return { run, commit, git, base, reviewed, head: merge("main") };
}

async function runCarry(
  { git, base, reviewed, head },
  {
    phase = "review",
    action = "synchronize",
    lastSha = reviewed,
    comments,
    statuses = [APPROVED],
    reviewComments = [],
    statusFails = false,
    updateFails = false,
  } = {},
) {
  const calls = [];
  const call = (name, fail) => async (args) => {
    calls.push([name, args]);
    if (fail) throw new Error(name);
  };
  const github = {
    paginate: async (endpoint, args) => endpoint(args),
    rest: {
      issues: {
        listComments: async (args) =>
          args.issue_number === 5
            ? (comments ?? [{ id: 9, user: BOT, body: summaryBody(lastSha) }])
            : [],
        updateComment: call("update", updateFails),
      },
      pulls: {
        listReviewComments: async (args) => ({
          data:
            args.pull_number === 5
              ? reviewComments.filter(
                  (comment) => comment.updated_at >= args.since,
                )
              : [],
        }),
      },
      repos: {
        listCommitStatusesForRef: async ({ ref }) => ({
          data: ref === lastSha ? statuses : [],
        }),
        createCommitStatus: call("status", statusFails),
      },
    },
  };
  const warnings = [];
  const isCarried = await didCarry({
    github,
    context: {
      repo: { owner: "o", repo: "r" },
      payload: { action, pull_request: { number: 5, base: { sha: base } } },
    },
    core: { info: () => {}, warning: (message) => warnings.push(message) },
    git,
    env: {
      PHASE: phase,
      SHA: head,
      STATUS_CONTEXT: "ai-review",
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ID: "1",
    },
  });
  return { isCarried, calls, warnings };
}

async function assertRefused(history, opts) {
  const { isCarried, calls } = await runCarry(history, opts);
  assert.equal(isCarried, false);
  assert.deepEqual(calls, []);
}

test("an approval carries over a merge of the base branch", async () => {
  const history = mergedMain();
  const { isCarried, calls, warnings } = await runCarry(history, {
    reviewComments: [{ updated_at: "2026-01-01T00:00:00Z" }],
  });
  assert.deepEqual(warnings, []);
  assert.equal(isCarried, true);
  assert.deepEqual(calls, [
    [
      "status",
      {
        owner: "o",
        repo: "r",
        sha: history.head,
        state: "success",
        context: "ai-review",
        description:
          "Approved by Claude; the PR's own changes are the same since",
        target_url: URL,
      },
    ],
    [
      "update",
      {
        owner: "o",
        repo: "r",
        comment_id: 9,
        body: carriedBody({
          body: summaryBody(history.reviewed),
          lastSha: history.reviewed,
          sha: history.head,
          url: URL,
        }),
      },
    ],
  ]);
});

test("only a push to a ready PR carries", async () => {
  const history = mergedMain();
  await assertRefused(history, { phase: "design" });
  await assertRefused(history, { action: "ready_for_review" });
});

test("a summary that names no earlier head of the branch is refused", async () => {
  const history = mergedMain();
  await assertRefused(history, { comments: [] });
  await assertRefused(history, {
    comments: [
      {
        id: 9,
        user: { login: "mallory" },
        body: summaryBody(history.reviewed),
      },
    ],
  });
  await assertRefused(history, { lastSha: history.head });
  await assertRefused(history, { lastSha: "f".repeat(40) });
});

test("a force-push with the same changes is refused", async () => {
  const history = mergedMain();
  history.run("checkout", "-q", "--detach", "main");
  const head = history.commit({ "pr.txt": lines({ 0: "pr" }) });
  await assertRefused({ ...history, head });
});

test("a reviewed head whose newest status isn't GitHub Actions' success is refused", async () => {
  const history = mergedMain();
  for (const statuses of [
    [],
    [{ ...APPROVED, context: "other" }],
    [{ ...APPROVED, state: "failure" }, APPROVED],
    [{ ...APPROVED, state: "pending" }, APPROVED],
    [
      { ...APPROVED, state: "failure", creator: { login: "mallory" } },
      APPROVED,
    ],
    [{ ...APPROVED, creator: { login: "mallory" } }],
    [{ ...APPROVED, creator: null }],
  ])
    await assertRefused(history, { statuses });
});

test("a review comment newer than the approval is refused", async () => {
  await assertRefused(mergedMain(), {
    reviewComments: [{ updated_at: "2026-01-03T00:00:00Z" }],
  });
});

test("a commit on top of the merge is refused", async () => {
  const history = mergedMain();
  await assertRefused({
    ...history,
    head: history.commit({ "extra.txt": "x\n" }),
  });
});

test("a merge that undoes the base branch's change is refused", async () => {
  const { run, commit, revertingMerge, git } = repo();
  const reviewed = commit({ "pr.txt": lines({ 0: "pr" }) });
  run("checkout", "-q", "main");
  const base = commit({ "main.txt": "new\n" });
  run("checkout", "-q", "pr");
  await assertRefused({
    git,
    base,
    reviewed,
    head: revertingMerge("main", { "main.txt": "old\n" }),
  });
});

test("a base branch change to a file the PR touches is refused", async () => {
  await assertRefused(mergedMain({ "pr.txt": lines({ 19: "main" }) }));
});

test("a submodule change that .gitmodules ignores is refused", async () => {
  const { run, commit, gitlink, git } = repo();
  const base = run("rev-parse", "main");
  commit({
    ".gitmodules":
      '[submodule "sub"]\n\tpath = sub\n\turl = https://example.com/sub\n\tignore = all\n',
  });
  const reviewed = gitlink("1".repeat(40));
  await assertRefused({ git, base, reviewed, head: gitlink("2".repeat(40)) });
});

test("several merge bases, at either head, are refused", async () => {
  const { run, commit, merge, git } = repo();
  const first = commit({ "pr.txt": lines({ 0: "pr" }) });
  run("checkout", "-q", "main");
  commit({ "main.txt": "new\n" });
  run("branch", "old-main");
  const base = merge("pr");
  run("checkout", "-q", "pr");
  const reviewed = merge("old-main");
  const head = merge("main");
  for (const heads of [
    { reviewed: first, head: reviewed },
    { reviewed, head },
  ]) {
    const { isCarried, calls, warnings } = await runCarry({
      git,
      base,
      ...heads,
    });
    assert.equal(isCarried, false);
    assert.deepEqual(calls, []);
    assert.equal(warnings.length, 1);
  }
});

test("a failed status leaves the summary on the reviewed head", async () => {
  const { isCarried, calls, warnings } = await runCarry(mergedMain(), {
    statusFails: true,
  });
  assert.equal(isCarried, false);
  assert.deepEqual(
    calls.map(([name]) => name),
    ["status"],
  );
  assert.equal(warnings.length, 1);
});

test("a failed summary edit reviews in full", async () => {
  const { isCarried, calls, warnings } = await runCarry(mergedMain(), {
    updateFails: true,
  });
  assert.equal(isCarried, false);
  assert.deepEqual(
    calls.map(([name]) => name),
    ["status", "update"],
  );
  assert.equal(warnings.length, 1);
});
