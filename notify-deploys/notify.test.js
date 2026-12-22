import assert from "node:assert/strict";
import test from "node:test";

import { row, ROWS, text } from "./fixtures.js";
import { main, run, SlackError } from "./notify.js";

const ENV = {
  "INPUT_WEBHOOK-URL": "https://hooks.example.com/services/1",
  INPUT_APPLICATION: "Backend",
  INPUT_VERSION: "v1.2.3",
  INPUT_ENVIRONMENT: "uat",
  INPUT_LINK: "",
  INPUT_RESULTS: "success",
  GITHUB_TRIGGERING_ACTOR: "octocat",
  GITHUB_SERVER_URL: "https://github.com",
  GITHUB_REPOSITORY: "example/repo",
  GITHUB_RUN_ID: "1",
};

test("run: resolves to 0 and prints nothing when the post succeeds", async (context) => {
  context.mock.method(globalThis, "fetch", async () => new Response("ok"));
  const printed = [];
  assert.equal(await run(ENV, (line) => printed.push(line)), 0);
  assert.deepEqual(printed, []);
});

test("main: posts the message built from the action inputs to the webhook", async (context) => {
  const fetch = context.mock.method(
    globalThis,
    "fetch",
    async () => new Response("ok"),
  );
  const timeout = context.mock.method(AbortSignal, "timeout");
  await main(ENV);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, "https://hooks.example.com/services/1");
  assert.equal(options.method, "POST");
  assert.equal(options.headers["Content-Type"], "application/json");
  assert.deepEqual(timeout.mock.calls[0].arguments, [30000]);
  assert.equal(options.signal, timeout.mock.calls[0].result);
  const payload = JSON.parse(options.body);
  assert.equal(payload.text, "[UAT] Success: Backend v1.2.3");
  assert.deepEqual(payload.blocks[1].rows, [
    ROWS[0],
    ROWS[1],
    row("Environment", text("UAT")),
    ROWS[3],
  ]);
  assert.equal(
    payload.blocks[2].text.text,
    "<https://github.com/example/repo/actions/runs/1|View run>",
  );
});

test("main: rejects when Slack answers with an error", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    async () => new Response("invalid_blocks", { status: 400 }),
  );
  await assert.rejects(main(ENV), SlackError);
});

test("main: passes the optional inputs to the message", async (context) => {
  const fetch = context.mock.method(
    globalThis,
    "fetch",
    async () => new Response("ok"),
  );
  await main({
    ...ENV,
    "INPUT_PREVIOUS-VERSION": "v1.2.2",
    INPUT_DETAILS: "Migrations: 2 applied",
    "INPUT_EXTRA-LINKS": "Changelog: https://example.com/compare",
  });
  const { blocks } = JSON.parse(fetch.mock.calls[0].arguments[1].body);
  assert.deepEqual(blocks[1].rows, [
    ROWS[0],
    row("Version", text("v1.2.2 → v1.2.3")),
    row("Environment", text("UAT")),
    ROWS[3],
    row("Migrations", text("2 applied")),
  ]);
  assert.equal(
    blocks[2].text.text,
    "<https://example.com/compare|Changelog> · <https://github.com/example/repo/actions/runs/1|View run>",
  );
});

test("main: encodes line breaks and percent signs in warnings so they cannot start a workflow command", async (context) => {
  context.mock.method(globalThis, "fetch", async () => new Response("ok"));
  const printed = [];
  await main(
    { ...ENV, INPUT_VERSION: "[v1\r::error::x\n100%](ftp://x)" },
    (line) => printed.push(line),
  );
  assert.deepEqual(printed, [
    '::warning::Dropped the Version link "v1%0D::error::x%0A100%25": it must be an http(s) URL without whitespace, |, < or >.',
  ]);
});
