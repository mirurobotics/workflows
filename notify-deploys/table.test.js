import assert from "node:assert/strict";
import test from "node:test";

import { build, link, row, ROWS, text } from "./fixtures.js";

const LABELS = "OutcomeVersionEnvironmentTriggered byPlan";
const VALUES = "✅ Successv1.2.3Stagingoctocat";
const ROOM = 10000 - LABELS.length - VALUES.length;

test("message: leaves out empty rows", () => {
  const { payload, table } = build({ version: "", environment: "" });
  assert.equal(payload.text, "Success: Backend");
  assert.deepEqual(table.rows, [ROWS[0], ROWS[3]]);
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

test("message: keeps table values as plain text, without mrkdwn escaping", () => {
  const { table } = build({
    version: "<https://example.com|v1> & `v2`",
    details: "Who: <!here>",
  });
  assert.deepEqual(table.rows, [
    ROWS[0],
    row("Version", text("<https://example.com|v1> & `v2`")),
    ROWS[2],
    ROWS[3],
    row("Who", text("<!here>")),
  ]);
});

test("message: links each [text](url) in a value, keeping the text around it", () => {
  const { table, warnings } = build({
    previousVersion: "[v1.2.2](https://example.com/v1.2.2)",
    version: "[v1.2.3](https://example.com/v1.2.3)",
    details:
      "Commits: [a1](https://example.com/a1)[b2](https://example.com/b2), see [all](https://example.com/all) for more",
  });
  assert.deepEqual(table.rows, [
    ROWS[0],
    row(
      "Version",
      link("https://example.com/v1.2.2", "v1.2.2"),
      text(" → "),
      link("https://example.com/v1.2.3", "v1.2.3"),
    ),
    ROWS[2],
    ROWS[3],
    row(
      "Commits",
      link("https://example.com/a1", "a1"),
      link("https://example.com/b2", "b2"),
      text(", see "),
      link("https://example.com/all", "all"),
      text(" for more"),
    ),
  ]);
  assert.deepEqual(warnings, []);
});

test("message: shows a link Slack cannot render as its text, with a warning", () => {
  const { table, warnings } = build({
    version: "[v1.2.3](https://example.com/a b)",
    details:
      "Plan: [plan](https://example.com/a|b) or [log](ftp://example.com)",
  });
  assert.deepEqual(table.rows, [
    ROWS[0],
    row("Version", text("v1.2.3")),
    ROWS[2],
    ROWS[3],
    row("Plan", text("plan"), text(" or "), text("log")),
  ]);
  assert.deepEqual(warnings, [
    'Dropped the Version link "v1.2.3": it must be an http(s) URL without whitespace, |, < or >.',
    'Dropped the Plan link "plan": it must be an http(s) URL without whitespace, |, < or >.',
    'Dropped the Plan link "log": it must be an http(s) URL without whitespace, |, < or >.',
  ]);
});

test("message: shows a link with an empty URL as its text, without a warning", () => {
  const { table, warnings } = build({ details: "Plan: [plan]() pending" });
  assert.deepEqual(table.rows, [
    ...ROWS,
    row("Plan", text("plan"), text(" pending")),
  ]);
  assert.deepEqual(warnings, []);
});

test("message: keeps brackets that do not form a link as text", () => {
  const value =
    "[draft] (pending) [](https://example.com) [open](https://example.com";
  const { table, warnings } = build({ details: `Plan: ${value}` });
  assert.deepEqual(table.rows, [...ROWS, row("Plan", text(value))]);
  assert.deepEqual(warnings, []);
});

test("message: shortens the table to Slack's 10,000-character limit and drops the rows past it, with a warning", () => {
  const { table, warnings } = build({
    details: `Plan: ${"x".repeat(ROOM + 50)}\nAfter: kept out`,
  });
  assert.deepEqual(table.rows, [
    ...ROWS,
    row("Plan", text("x".repeat(ROOM - 1) + "…")),
  ]);
  assert.deepEqual(warnings, [
    "Shortened the table to fit Slack's 10,000-character limit.",
  ]);
});

test("message: warns when a label uses up the room left and drops its row", () => {
  const { table, warnings } = build({
    details: `Plan: ${"x".repeat(ROOM - "After".length)}\nAfter: kept out`,
  });
  assert.deepEqual(table.rows, [
    ...ROWS,
    row("Plan", text("x".repeat(ROOM - "After".length))),
  ]);
  assert.deepEqual(warnings, [
    "Shortened the table to fit Slack's 10,000-character limit.",
  ]);
});

test("message: never cuts an emoji in half when shortening the table", () => {
  const { table } = build({ details: `Plan: ${"x".repeat(ROOM - 2)}😀😀` });
  assert.deepEqual(
    table.rows.at(-1),
    row("Plan", text("x".repeat(ROOM - 2) + "…")),
  );
});

test("message: drops the rows past Slack's 100-row limit, with a warning", () => {
  const details = Array.from({ length: 100 }, (_, i) => `Row ${i}: ${i}`).join(
    "\n",
  );
  const { table, warnings } = build({ details });
  assert.equal(table.rows.length, 100);
  assert.deepEqual(table.rows.at(-1), row("Row 95", text("95")));
  assert.deepEqual(warnings, ["Dropped 4 rows to fit Slack's 100-row limit."]);
});
