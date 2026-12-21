import assert from "node:assert/strict";
import test from "node:test";

import { run } from "./fixtures.js";

const ATTRIBUTION =
  '<!-- claude-projects-attribution: {"github_login":"x"} -->\n';
const NO_OTHER_CHECKS = { maxChars: 0, requireLinearIssue: false };

test("check: fails a Claude project PR with no task label", async () => {
  const out = await run(ATTRIBUTION, NO_OTHER_CHECKS);
  assert.match(
    out.failed[0],
    /no task label.*`task: PR Board`.*re-run this job/,
  );
  assert.equal(
    (
      await run(ATTRIBUTION, {
        ...NO_OTHER_CHECKS,
        labels: [{ name: "task:" }, { name: "task:PR Board" }],
      })
    ).failed.length,
    1,
  );
  assert.equal(
    (await run(ATTRIBUTION, { ...NO_OTHER_CHECKS, user: { type: "Bot" } }))
      .failed.length,
    1,
  );
});

test("check: passes a Claude project PR with a task label from the live PR", async () => {
  assert.deepEqual(
    (
      await run(ATTRIBUTION, {
        ...NO_OTHER_CHECKS,
        labels: [{ name: "stale" }, { name: "task: PR Board" }],
      })
    ).failed,
    [],
  );
});

test("check: needs no task label on a PR not opened from a Claude project, or when turned off", async () => {
  assert.deepEqual((await run("x", NO_OTHER_CHECKS)).failed, []);
  assert.deepEqual(
    (await run("The marker is `" + ATTRIBUTION.trim() + "`", NO_OTHER_CHECKS))
      .failed,
    [],
  );
  assert.deepEqual(
    (await run(ATTRIBUTION, { ...NO_OTHER_CHECKS, requireTaskLabel: false }))
      .failed,
    [],
  );
});

function gitChanging(lines) {
  const outputs = {
    diff: `${lines}\t0\ta.txt\0`,
    "check-attr": "a.txt\0linguist-generated\0unspecified\0",
    "cat-file": "x\n",
  };
  return async (args) => outputs[args[0]];
}

async function gitNotRun() {
  throw new Error("git ran");
}

test("check: passes a PR at the line limit and fails one over it", async () => {
  assert.deepEqual(
    (await run("x", { ...NO_OTHER_CHECKS, maxLines: 10, git: gitChanging(10) }))
      .failed,
    [],
  );
  const out = await run("x", {
    ...NO_OTHER_CHECKS,
    maxLines: 10,
    git: gitChanging(11),
  });
  assert.match(
    out.failed[0],
    /changes 11 lines.*limit is 10\. Split it.*`linguist-generated=true`/,
  );
});

test("check: skips the line limit on a bot PR and when turned off", async () => {
  assert.deepEqual(
    (
      await run("x", {
        ...NO_OTHER_CHECKS,
        maxLines: 10,
        git: gitNotRun,
        user: { type: "Bot" },
      })
    ).failed,
    [],
  );
  assert.deepEqual(
    (await run("x", { ...NO_OTHER_CHECKS, maxLines: 0, git: gitNotRun }))
      .failed,
    [],
  );
});
