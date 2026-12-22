import assert from "node:assert/strict";
import test from "node:test";

import { ISSUE_URL, LINK, LINK_HTML, rendered, run } from "./fixtures.js";

test("check: fails a PR with no Linear issue and names the label", async () => {
  const out = await run("x");
  assert.match(
    out.failed[0],
    /no Linear issue.*re-run this job.*no-linear-issue/,
  );
});

test("check: passes a rendered link to the Linear issue, with or without a slug", async () => {
  assert.deepEqual(
    (await run(LINK, { maxChars: 0, html: LINK_HTML })).failed,
    [],
  );
  assert.deepEqual(
    (
      await run(LINK, {
        maxChars: 0,
        html: rendered(`${ISSUE_URL}/a-thing`, "ENG-1"),
      })
    ).failed,
    [],
  );
});

test("check: fails a bare issue ID in the description, title or branch", async () => {
  assert.equal((await run("Part of ENG-1", { maxChars: 0 })).failed.length, 1);
  assert.equal(
    (await run("x", { maxChars: 0, title: "feat: a thing (ENG-1)" })).failed
      .length,
    1,
  );
  assert.equal(
    (await run("x", { maxChars: 0, head: { ref: "ben/eng-1-a-thing" } })).failed
      .length,
    1,
  );
});

test("check: fails a rendered link that is not to the issue it names in the mirurobotics workspace", async () => {
  assert.equal(
    (
      await run(LINK, {
        maxChars: 0,
        html: rendered("https://linear.app/mirurobotics/issue/ENG-12", "ENG-1"),
      })
    ).failed.length,
    1,
  );
  assert.equal(
    (
      await run(LINK, {
        maxChars: 0,
        html: rendered("https://linear.app/other/issue/ENG-1", "ENG-1"),
      })
    ).failed.length,
    1,
  );
  assert.equal(
    (await run(LINK, { maxChars: 0, html: rendered(`${ISSUE_URL}/`, "ENG-1") }))
      .failed.length,
    1,
  );
  assert.equal(
    (await run(LINK, { maxChars: 0, html: rendered(ISSUE_URL, ISSUE_URL) }))
      .failed.length,
    1,
  );
});

test("check: reads the label from the live PR, not the event", async () => {
  assert.deepEqual(
    (await run("x", { labels: [{ name: "no-linear-issue" }] })).failed,
    [],
  );
});
