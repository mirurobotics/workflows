import assert from "node:assert/strict";
import test from "node:test";

import { build, row, ROWS, RUN_URL, text } from "./fixtures.js";
import { InputError, main, run, SlackError } from "./notify.js";

test("message: shows the application, the rows in a table and a link to the run", () => {
  const { payload, warnings } = build();
  assert.deepEqual(payload, {
    text: "[Staging] Success: Backend v1.2.3",
    unfurl_links: false,
    unfurl_media: false,
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", verbatim: true, text: "*Backend*" },
      },
      {
        type: "table",
        column_settings: [{ is_wrapped: false }, { is_wrapped: true }],
        rows: ROWS,
      },
      {
        type: "section",
        text: { type: "mrkdwn", verbatim: true, text: `<${RUN_URL}|View run>` },
      },
    ],
  });
  assert.deepEqual(warnings, []);
});

test("message: names each environment", () => {
  assert.match(
    build({ environment: "production" }).payload.text,
    /^\[Production\]/,
  );
  assert.match(build({ environment: "uat" }).payload.text, /^\[UAT\]/);
});

test("message: picks the outcome from the results", () => {
  const statuses = {
    "success failure cancelled": "❌ Failed",
    "success cancelled": "⚠️ Cancelled",
    " success\n success ": "✅ Success",
    "success skipped": "⏭️ Skipped",
  };
  for (const [results, status] of Object.entries(statuses)) {
    assert.deepEqual(
      build({ results }).table.rows[0],
      row("Outcome", text(status)),
    );
  }
});

test("message: shows the link only on success", () => {
  const link = "https://example.com/release";
  assert.equal(
    build({ link }).links,
    `<https://example.com/release|Open Backend> · <${RUN_URL}|View run>`,
  );
  for (const results of ["failure", "success cancelled", "success skipped"]) {
    assert.equal(build({ link, results }).links, `<${RUN_URL}|View run>`);
  }
});

test("message: drops a link Slack cannot render, with a warning", () => {
  for (const link of [
    "https://example.com/a|b",
    "https://example.com/a b",
    "https://example.com/a<b",
    "https://example.com/a>b",
    "ftp://example.com",
  ]) {
    const { links, warnings } = build({ link });
    assert.equal(links, `<${RUN_URL}|View run>`);
    assert.deepEqual(warnings, [
      "Dropped link: it must be an http(s) URL without whitespace, |, < or >.",
    ]);
  }
});

test("message: escapes the mrkdwn inputs so they cannot ping or fake a link", () => {
  const { payload, header } = build({
    application: "<!channel> & co",
    version: "<https://example.com|v1>",
  });
  assert.equal(
    payload.text,
    "[Staging] Success: &lt;!channel&gt; &amp; co &lt;https://example.com|v1&gt;",
  );
  assert.equal(header, "*&lt;!channel&gt; &amp; co*");
  const { links } = build({
    application: "<!channel> & co",
    link: "https://example.com/release",
  });
  assert.equal(
    links,
    `<https://example.com/release|Open &lt;!channel&gt; &amp; co> · <${RUN_URL}|View run>`,
  );
});

test("message: rejects missing required inputs", () => {
  assert.throws(() => build({ application: "" }), InputError);
  assert.throws(() => build({ results: "  " }), InputError);
});

test("message: rejects an unknown environment", () => {
  for (const environment of ["prod", "toString"]) {
    assert.throws(() => build({ environment }), InputError);
  }
});

test("message: shows only the link text of the version in the fallback text", () => {
  const version =
    "release [v1.2.3](https://example.com/v1.2.3) with [notes](https://example.com/a|b) and [log]()";
  assert.equal(
    build({ version }).payload.text,
    "[Staging] Success: Backend release v1.2.3 with notes and log",
  );
});

test("message: adds extra links before View run on any outcome, skipping empty URLs", () => {
  const extraLinks =
    "Changelog: https://example.com/compare/v1...v2\nTerraform plan: \nA<b>: https://example.com/job/1";
  const { links, warnings } = build({ extraLinks, results: "failure" });
  assert.equal(
    links,
    `<https://example.com/compare/v1...v2|Changelog> · <https://example.com/job/1|A&lt;b&gt;> · <${RUN_URL}|View run>`,
  );
  assert.deepEqual(warnings, []);
});

test("message: puts the link first, then extra links, then View run", () => {
  const { links } = build({
    link: "https://example.com/release",
    extraLinks: "Changelog: https://example.com/compare",
  });
  assert.equal(
    links,
    "<https://example.com/release|Open Backend> · <https://example.com/compare|Changelog> · <https://github.com/example/repo/actions/runs/1|View run>",
  );
});

test("message: drops a malformed extra link or one Slack cannot render, with a warning", () => {
  const extraLinks =
    "not a link\nBad: https://example.com/a|b\nLess: https://example.com/a<b\nMore: https://example.com/><!channel><https://example.com";
  const { links, warnings } = build({ extraLinks });
  assert.equal(
    links,
    "<https://github.com/example/repo/actions/runs/1|View run>",
  );
  assert.deepEqual(warnings, [
    'Dropped a line of extra-links: it must be "Text: URL".',
    'Dropped extra-links "Bad": it must be an http(s) URL without whitespace, |, < or >.',
    'Dropped extra-links "Less": it must be an http(s) URL without whitespace, |, < or >.',
    'Dropped extra-links "More": it must be an http(s) URL without whitespace, |, < or >.',
  ]);
});

test("message: drops the extra links that would pass Slack's section limit, with a warning", () => {
  const url = `https://example.com/${"p".repeat(80)}`;
  const extraLinks = Array.from(
    { length: 40 },
    (_, i) => `Link ${i}: ${url}`,
  ).join("\n");
  const { links, warnings } = build({ extraLinks });
  const kept = links.split("|Link ").length - 1;
  assert.ok(kept > 0 && kept < 40);
  assert.match(
    links,
    new RegExp(
      `\\|Link ${kept - 1}> · <https://github\\.com/example/repo/actions/runs/1\\|View run>$`,
    ),
  );
  assert.ok(links.length <= 3000);
  assert.ok(links.length + ` · <${url}|Link ${kept}>`.length > 3000);
  assert.deepEqual(warnings, [
    `Dropped ${40 - kept} of extra-links to fit Slack's 3,000-character limit.`,
  ]);
});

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
