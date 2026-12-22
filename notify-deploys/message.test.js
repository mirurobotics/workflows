import assert from "node:assert/strict";
import test from "node:test";

import { build, link, row, ROWS, RUN_URL, text } from "./fixtures.js";
import { InputError } from "./notify.js";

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

test("message: leaves out empty rows", () => {
  const { payload, table } = build({ version: "", environment: "" });
  assert.equal(payload.text, "Success: Backend");
  assert.deepEqual(table.rows, [ROWS[0], ROWS[3]]);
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

test("message: shows the version it replaces when it differs", () => {
  assert.deepEqual(
    build({ previousVersion: "v1.2.1" }).table.rows[1],
    row("Version", text("v1.2.1 → v1.2.3")),
  );
  assert.deepEqual(
    build({ previousVersion: "v1.2.3" }).table.rows[1],
    row("Version", text("v1.2.3")),
  );
  assert.deepEqual(
    build({ previousVersion: "v1.2.1", version: "" }).table.rows,
    [ROWS[0], ROWS[2], ROWS[3]],
  );
});

test("message: compares versions by their link text", () => {
  const { table } = build({
    previousVersion: "v1.2.3",
    version: "[v1.2.3](https://example.com/v1.2.3)",
  });
  assert.deepEqual(
    table.rows[1],
    row("Version", link("https://example.com/v1.2.3", "v1.2.3")),
  );
});

test("message: shows only the link text of the version in the fallback text", () => {
  const version =
    "release [v1.2.3](https://example.com/v1.2.3) with [notes](https://example.com/a|b) and [log]()";
  assert.equal(
    build({ version }).payload.text,
    "[Staging] Success: Backend release v1.2.3 with notes and log",
  );
});

test("message: adds detail rows after the others", () => {
  const details =
    "Infrastructure: 9d0af41\n\n  Terraform :  1 to add, 0 to change  \nMigrations:   ";
  const { table, warnings } = build({ details });
  assert.deepEqual(table.rows, [
    ...ROWS,
    row("Infrastructure", text("9d0af41")),
    row("Terraform", text("1 to add, 0 to change")),
  ]);
  assert.deepEqual(warnings, []);
});

test("message: drops a malformed detail line, with a warning", () => {
  const { table, warnings } = build({
    details: "Migrations 2 applied\n: no label\nWho: octocat",
  });
  assert.deepEqual(table.rows, [...ROWS, row("Who", text("octocat"))]);
  assert.deepEqual(warnings, [
    'Dropped a line of details: it must be "Label: value".',
    'Dropped a line of details: it must be "Label: value".',
  ]);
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
