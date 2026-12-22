import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { commentBody, record } from "./record.js";

const SHA = "f".repeat(40);
const URL = "https://github.com/o/r/actions/runs/1";
const BOT = { login: "github-actions[bot]" };

test("commentBody gives the verdict, the reason and the rule", () => {
  assert.equal(
    commentBody({
      needs_human: true,
      rule: 7,
      reason: "Adds a dependency.",
      sha: SHA,
      url: URL,
    }),
    `### Review gate: human needed for \`fffffff\`\n\nAdds a dependency. (rule 7)\n\nTrial: this comment approves nothing, and a human still reviews every PR.\n\n[Run](${URL})`,
  );
});

test("commentBody cites no rule when none applies", () => {
  for (const rule of [null, undefined]) {
    assert.doesNotMatch(
      commentBody({
        needs_human: true,
        rule,
        reason: "Unsure.",
        sha: SHA,
        url: URL,
      }),
      /\(rule/,
    );
  }
});

async function runRecord({ result, comments = [] }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "record-"));
  const calls = [];
  const listed = [];
  const call = (name) => async (args) => {
    calls.push([name, args]);
  };
  const github = {
    paginate: async (_, args) => {
      listed.push(args.issue_number);
      return comments;
    },
    rest: {
      issues: {
        listComments: () => {},
        updateComment: call("update"),
        createComment: call("create"),
      },
    },
  };
  const warnings = [];
  const env = {
    SHA,
    PR_NUMBER: "5",
    RESULT: result,
    GITHUB_STEP_SUMMARY: path.join(root, "summary.md"),
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_REPOSITORY: "o/r",
    GITHUB_RUN_ID: "1",
  };
  await record({
    github,
    context: { repo: { owner: "o", repo: "r" } },
    core: { warning: (message) => warnings.push(message) },
    env,
  });
  return {
    calls,
    listed,
    warnings,
    summary: fs.readFileSync(env.GITHUB_STEP_SUMMARY, "utf8"),
  };
}

const notNeeded = JSON.stringify({
  needs_human: false,
  rule: null,
  reason: "Moves a function.",
});

test("the first answer creates the comment", async () => {
  const { calls, warnings, summary } = await runRecord({ result: notNeeded });
  assert.deepEqual(
    calls.map(([name, args]) => [name, args.issue_number]),
    [["create", 5]],
  );
  assert.match(
    calls[0][1].body,
    /^### Review gate: human not needed for `fffffff`\n\nMoves a function\.\n/,
  );
  assert.equal(summary, calls[0][1].body + "\n");
  assert.deepEqual(warnings, []);
});

test("an answer that needs a human keeps its reason and rule", async () => {
  const { calls, warnings } = await runRecord({
    result: JSON.stringify({
      needs_human: true,
      rule: 7,
      reason: "Adds a dependency.",
    }),
  });
  assert.match(
    calls[0][1].body,
    /^### Review gate: human needed for `fffffff`\n\nAdds a dependency\. \(rule 7\)\n/,
  );
  assert.deepEqual(warnings, []);
});

test("later answers edit the bot's own comment", async () => {
  const comments = [
    {
      id: 1,
      user: { login: "mallory" },
      body: "### Review gate: human not needed",
    },
    { id: 2, user: BOT, body: "### AI review: approve" },
    { id: 3, user: BOT, body: "### Review gate: human needed" },
  ];
  const { calls, listed } = await runRecord({ result: notNeeded, comments });
  assert.deepEqual(listed, [5]);
  assert.deepEqual(
    calls.map(([name, args]) => [name, args.comment_id]),
    [["update", 3]],
  );
  assert.match(calls[0][1].body, /Moves a function\./);
});

test("a human is needed when Claude gives no usable answer", async () => {
  for (const result of [
    "",
    "not json",
    '{"needs_human":"false","rule":null,"reason":"x"}',
    '{"needs_human":false,"rule":null}',
    '{"needs_human":false,"rule":1,"reason":"x"}',
  ]) {
    const { calls, warnings } = await runRecord({ result });
    assert.match(
      calls[0][1].body,
      /^### Review gate: human needed for `fffffff`\n\nThe check gave no usable answer/,
    );
    assert.equal(warnings.length, 1);
  }
});
