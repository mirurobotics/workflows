import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { didCarry } from "./carry.js";

const URL = "https://github.com/o/r/actions/runs/1";
const BOT = { login: "github-actions[bot]" };
const APPROVED = {
  context: "ai-review",
  state: "success",
  creator: BOT,
  created_at: "2026-01-02T00:00:00Z",
};

function mergedMain(mainFiles = { "main.txt": "new\n" }) {
  const { run, commit, merge, git } = repo();
  const reviewed = commit({ "pr.txt": lines({ 0: "pr" }) });
  run("checkout", "-q", "main");
  const base = commit(mainFiles);
  run("checkout", "-q", "pr");
  return { run, commit, git, base, reviewed, head: merge("main") };
}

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
  run("init", "-q", "-b", "main");
  run("config", "user.email", "t@example.com");
  run("config", "user.name", "T");
  commit({ "pr.txt": lines(), "main.txt": "old\n" });
  run("checkout", "-qb", "pr");
  return {
    run,
    commit,
    ...commitCommands({ run, commit }),
    git: async (args) => run(...args),
  };
}

function commitCommands({ run, commit }) {
  const gitlink = (sha) => {
    run("update-index", "--add", "--cacheinfo", `160000,${sha},sub`);
    run("commit", "-qm", "gitlink");
    return run("rev-parse", "HEAD");
  };
  const merge = (branch) => {
    run("merge", "-q", "--no-edit", "--no-ff", branch);
    return run("rev-parse", "HEAD");
  };
  const revertingMerge = (branch, files) => {
    run("merge", "-q", "--no-commit", "--no-ff", branch);
    return commit(files);
  };
  return { gitlink, merge, revertingMerge };
}

const lines = (over = {}) =>
  Array.from({ length: 20 }, (_, i) => over[i] ?? `line ${i}`).join("\n") +
  "\n";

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
  const github = fakeGithub({
    call,
    lastSha,
    comments,
    statuses,
    reviewComments,
    statusFails,
    updateFails,
  });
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

function fakeGithub({
  call,
  lastSha,
  comments,
  statuses,
  reviewComments,
  statusFails,
  updateFails,
}) {
  return {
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
}

const summaryBody = (sha) =>
  `### AI review: approve for \`${sha.slice(0, 7)}\`\n\nFine.\n<!-- ai-review sha=${sha} -->`;

export { APPROVED, lines, mergedMain, repo, runCarry, summaryBody, URL };
