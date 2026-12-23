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
    `### Review gate: needs human for \`fffffff\`\n\nAdds a dependency. (rule 7)\n\nTrial: this comment approves nothing, and a human still reviews every PR.\n\n[Run](${URL})`,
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

async function runRecord({
  result,
  comments = [],
  removeStatus,
  addStatus,
  autoMerge = "false",
  calls = [],
}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "record-"));
  const listed = [];
  const labels = [];
  const github = fakeGithub({
    comments,
    removeStatus,
    addStatus,
    calls,
    labels,
    listed,
  });
  const warnings = [];
  const outputs = {};
  const env = {
    SHA,
    AUTO_MERGE: autoMerge,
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
    core: {
      warning: (message) => warnings.push(message),
      setOutput: (name, value) => {
        outputs[name] = value;
      },
    },
    env,
  });
  return {
    calls,
    labels,
    listed,
    outputs,
    warnings,
    summary: fs.readFileSync(env.GITHUB_STEP_SUMMARY, "utf8"),
  };
}

function fakeGithub({
  comments,
  removeStatus,
  addStatus,
  calls,
  labels,
  listed,
}) {
  const call = (name) => async (args) => {
    calls.push([name, args]);
  };
  return {
    paginate: async (_, args) => {
      listed.push(args.issue_number);
      return comments;
    },
    rest: {
      issues: {
        listComments: () => {},
        updateComment: call("update"),
        createComment: call("create"),
        addLabels: async (args) => {
          if (addStatus) throw new LabelError(addStatus);
          labels.push(["add", args.issue_number, ...args.labels]);
        },
        removeLabel: async (args) => {
          labels.push(["remove", args.issue_number, args.name]);
          if (removeStatus) throw new LabelError(removeStatus);
        },
      },
    },
  };
}

class LabelError extends Error {
  constructor(status) {
    super(`label change failed with ${status}`);
    this.status = status;
  }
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
    /^### Review gate: no human needed for `fffffff`\n\nMoves a function\.\n/,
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
    /^### Review gate: needs human for `fffffff`\n\nAdds a dependency\. \(rule 7\)\n/,
  );
  assert.deepEqual(warnings, []);
});

test("the label follows the answer, whether or not the other one was there", async () => {
  const needed = JSON.stringify({
    needs_human: true,
    rule: null,
    reason: "Unsure.",
  });
  for (const removeStatus of [undefined, 404]) {
    assert.deepEqual(
      (await runRecord({ result: needed, removeStatus })).labels,
      [
        ["remove", 5, "no human needed"],
        ["add", 5, "needs human"],
      ],
    );
    assert.deepEqual(
      (await runRecord({ result: notNeeded, removeStatus })).labels,
      [
        ["remove", 5, "needs human"],
        ["add", 5, "no human needed"],
      ],
    );
  }
});

test("a label that cannot change fails the step after the comment", async () => {
  for (const failure of [
    { removeStatus: 500 },
    { removeStatus: 404, addStatus: 422 },
  ]) {
    const calls = [];
    await assert.rejects(
      runRecord({ result: notNeeded, calls, ...failure }),
      LabelError,
    );
    assert.equal(calls.length, 1);
  }
});

test("with auto-merge the comment says what happens next", async () => {
  const needed = JSON.stringify({
    needs_human: true,
    rule: null,
    reason: "Unsure.",
  });
  const waits = await runRecord({ result: needed, autoMerge: "true" });
  assert.match(waits.calls[0][1].body, /waits for a human review/);
  assert.equal(waits.outputs.needs_human, true);
  const passes = await runRecord({ result: notNeeded, autoMerge: "true" });
  assert.match(passes.calls[0][1].body, /asks for no human review of this PR/);
  assert.equal(passes.outputs.needs_human, false);
  const trial = await runRecord({ result: notNeeded, autoMerge: "false" });
  assert.match(trial.calls[0][1].body, /Trial: this comment approves nothing/);
});

test("later answers edit the bot's own comment", async () => {
  const comments = [
    {
      id: 1,
      user: { login: "mallory" },
      body: "### Review gate: no human needed",
    },
    { id: 2, user: BOT, body: "### AI review: approve" },
    { id: 3, user: BOT, body: "### Review gate: needs human" },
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
    const { calls, labels, outputs, warnings } = await runRecord({ result });
    assert.equal(outputs.needs_human, true);
    assert.deepEqual(labels.at(-1), ["add", 5, "needs human"]);
    assert.match(
      calls[0][1].body,
      /^### Review gate: needs human for `fffffff`\n\nThe check gave no usable answer/,
    );
    assert.equal(warnings.length, 1);
  }
});
