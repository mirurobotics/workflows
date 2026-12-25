import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { prepare } from "./prepare.js";

const HEAD = "b".repeat(40);
const BASE = "d".repeat(40);
const MERGE_BASE = "e".repeat(40);

async function runPrepare({
  body = null,
  internalTool = "false",
  fromFork = "false",
  numstat = "1\t0\tsrc/a.ts\0",
  shown = {},
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prepare-"));
  const outputs = {};
  const core = {
    setOutput: (name, value) => {
      outputs[name] = value;
    },
  };
  const context = {
    payload: { pull_request: { title: "T", body, base: { sha: BASE } } },
  };
  const calls = [];
  const git = async (args) => {
    calls.push(args);
    if (args[0] === "merge-base") return `${MERGE_BASE}\n`;
    if (args[0] === "ls-tree") return `100644 blob 0\t${args.at(-1)}\n`;
    if (args[0] === "show") {
      assert.ok(args[1] in shown, args[1]);
      return shown[args[1]];
    }
    return args.includes("--numstat") ? numstat : "diff --git a/f b/f\n";
  };
  await prepare({
    context,
    core,
    git,
    env: {
      SHA: HEAD,
      FROM_FORK: fromFork,
      INTERNAL_TOOL: internalTool,
      GITHUB_WORKSPACE: root,
    },
  });
  const read = (file) =>
    fs.readFileSync(path.join(root, "review-gate-context", file), "utf8");
  return { outputs, calls, read };
}

test("the context holds the description and the diff since the merge base", async () => {
  const { calls, read } = await runPrepare({ body: "Why." });
  assert.equal(read("pr-description.md"), "# T\n\nWhy.\n");
  assert.equal(
    (await runPrepare({ body: null })).read("pr-description.md"),
    "# T\n\n\n",
  );
  assert.equal(read("pr.diff"), "diff --git a/f b/f\n");
  assert.deepEqual(calls[0], ["merge-base", BASE, HEAD]);
  assert.deepEqual(calls[1].slice(-2), [MERGE_BASE, HEAD]);
});

test("the prompt starts with the rules and says where the PR is", async () => {
  const { outputs } = await runPrepare();
  assert.match(outputs.prompt, /^# When a PR needs a human\n/);
  for (const file of ["pr-description.md", "pr.diff"])
    assert.ok(outputs.prompt.includes(`./review-gate-context/${file}`), file);
  assert.equal(outputs.answer, undefined);
});

test("the prompt says when the repo is an internal tool", async () => {
  for (const internalTool of ["true", "false"]) {
    const { outputs } = await runPrepare({ internalTool });
    assert.equal(
      outputs.prompt.includes("This repo is an internal tool"),
      internalTool === "true",
    );
  }
});

test("Claude can only read, and must answer the schema", async () => {
  const { outputs } = await runPrepare();
  assert.match(outputs.claude_args, /^--allowedTools "Read,Grep,Glob"$/m);
  const denied = outputs.claude_args
    .match(/^--disallowedTools "(.*)"$/m)[1]
    .split(",");
  for (const rule of [
    "Read(./.git/**)",
    "Read(//proc/**)",
    "Bash",
    "Write",
    "WebFetch",
  ])
    assert.ok(denied.includes(rule), rule);
  const schema = JSON.parse(
    outputs.claude_args.match(/^--json-schema '(.*)'$/m)[1],
  );
  assert.deepEqual(schema.required, ["needs_human", "rule", "reason"]);
});

test("a PR from a fork answers without git or Claude, even in an internal tool", async () => {
  const { outputs, calls } = await runPrepare({
    internalTool: "true",
    fromFork: "true",
  });
  assert.deepEqual(JSON.parse(outputs.answer), {
    needs_human: true,
    rule: null,
    reason: "Comes from a fork. A human always reviews those.",
  });
  assert.equal(outputs.prompt, undefined);
  assert.deepEqual(calls, []);
});

test("an always-human path answers without Claude, even in an internal tool", async () => {
  const { outputs } = await runPrepare({
    internalTool: "true",
    numstat: "1\t0\t.github/workflows/ci.yml\0",
  });
  assert.deepEqual(JSON.parse(outputs.answer), {
    needs_human: true,
    rule: null,
    reason:
      "Changes `.github/workflows/ci.yml`. A human always reviews CI and GitHub settings.",
  });
  assert.equal(outputs.prompt, undefined);
});

test("a lowered coverage minimum answers without Claude, even in an internal tool", async () => {
  const { outputs } = await runPrepare({
    internalTool: "true",
    numstat: "1\t1\tsrc/.covgate\0",
    shown: {
      [`${MERGE_BASE}:src/.covgate`]: "90\n",
      [`${HEAD}:src/.covgate`]: "80\n",
    },
  });
  assert.deepEqual(JSON.parse(outputs.answer), {
    needs_human: true,
    rule: null,
    reason:
      "Lowers the coverage minimum in `src/.covgate`. A human always reviews lower coverage minimums.",
  });
  assert.equal(outputs.prompt, undefined);
});

test("a file name cannot break out of its code span", async () => {
  const { outputs } = await runPrepare({ numstat: "1\t0\tdb/a`\n@b.sql\0" });
  assert.equal(
    JSON.parse(outputs.answer).reason,
    "Changes `db/a??@b.sql`. A human always reviews database schema.",
  );
});
