import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  notesWithoutSummary,
  readNotes,
  SummaryError,
  summaryFromResult,
  writeSummary,
} from "./summary.js";

const NOTES = "## Changelog\n### Features\n* feat: a thing\n";
const SUMMARY_BLOCK =
  "<!-- release-summary -->\n## Summary\n\n- Adds a thing (#1).\n\n<!-- /release-summary -->\n";
const context = { repo: { owner: "o", repo: "r" } };
const NEW_RESULT = JSON.stringify({
  is_error: false,
  result: "- Fixes a typo (#2).",
});
const NEW_SUMMARY_BLOCK = SUMMARY_BLOCK.replace(
  "- Adds a thing (#1).",
  "- Fixes a typo (#2).",
);

function read(body) {
  const out = { info: [], outputs: {}, requests: [] };
  const core = {
    info: (message) => out.info.push(message),
    setOutput: (name, value) => {
      out.outputs[name] = value;
    },
  };
  const github = {
    rest: {
      repos: {
        getReleaseByTag: async (params) => {
          out.requests.push(withoutRequest(params));
          return { data: { id: 7, body } };
        },
      },
    },
  };
  const notesPath = path.join(tempDir(), "notes.md");
  return readNotes({ github, context, core, tag: "v1.2.0", notesPath }).then(
    () => ({ ...out, notesPath }),
  );
}

function write(
  result,
  { currentBody = NOTES, updates = [], warnings = [] } = {},
) {
  const dir = tempDir();
  const notesPath = path.join(dir, "notes.md");
  const resultPath = path.join(dir, "result.json");
  fs.writeFileSync(notesPath, NOTES);
  fs.writeFileSync(resultPath, result);
  const core = { warning: (message) => warnings.push(message) };
  const github = {
    rest: {
      repos: {
        getRelease: async () => ({ data: { id: 7, body: currentBody } }),
        updateRelease: async (params) => {
          updates.push(withoutRequest(params));
        },
      },
    },
  };
  return writeSummary({
    github,
    context,
    core,
    releaseId: 7,
    notesPath,
    resultPath,
  }).then(() => updates);
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "release-summary-"));
}

function withoutRequest(params) {
  const rest = { ...params };
  delete rest.request;
  return rest;
}

test("readNotes: writes the notes and outputs the release ID", async () => {
  const out = await read(NOTES);
  assert.deepEqual(out.requests, [{ owner: "o", repo: "r", tag: "v1.2.0" }]);
  assert.equal(fs.readFileSync(out.notesPath, "utf8"), NOTES);
  assert.deepEqual(out.outputs, { "release-id": 7 });
});

test("readNotes: drops an earlier summary", async () => {
  const out = await read(SUMMARY_BLOCK + NOTES);
  assert.equal(fs.readFileSync(out.notesPath, "utf8"), NOTES);
});

test("readNotes: skips a release with no notes", async () => {
  for (const body of [null, " \n", SUMMARY_BLOCK]) {
    const out = await read(body);
    assert.deepEqual(out.outputs, {});
    assert.equal(fs.existsSync(out.notesPath), false);
    assert.deepEqual(out.info, ["Release v1.2.0 has no notes to summarize."]);
  }
});

test("notesWithoutSummary: keeps notes that only mention the markers", () => {
  const body = `${NOTES}<!-- release-summary -->\n`;
  assert.equal(notesWithoutSummary(body), body);
  assert.equal(
    notesWithoutSummary("<!-- release-summary -->\nno end marker"),
    "<!-- release-summary -->\nno end marker",
  );
  assert.equal(
    notesWithoutSummary(NOTES + SUMMARY_BLOCK),
    NOTES + SUMMARY_BLOCK,
  );
});

test("writeSummary: puts the summary above the notes", async () => {
  const warnings = [];
  const updates = await write(
    JSON.stringify({ is_error: false, result: "\n- Adds a thing (#1).\n" }),
    { warnings },
  );
  assert.deepEqual(updates, [
    { owner: "o", repo: "r", release_id: 7, body: SUMMARY_BLOCK + NOTES },
  ]);
  assert.deepEqual(warnings, []);
});

test("writeSummary: replaces an earlier summary without a warning", async () => {
  const warnings = [];
  const updates = await write(NEW_RESULT, {
    currentBody: SUMMARY_BLOCK + NOTES,
    warnings,
  });
  assert.equal(updates[0].body, NEW_SUMMARY_BLOCK + NOTES);
  assert.deepEqual(warnings, []);
});

test("writeSummary: keeps notes edited while Claude ran and replaces an earlier summary", async () => {
  const edited = `${NOTES}* fix: a typo\n`;
  const warnings = [];
  const updates = await write(NEW_RESULT, {
    currentBody: SUMMARY_BLOCK + edited,
    warnings,
  });
  assert.equal(updates[0].body, NEW_SUMMARY_BLOCK + edited);
  assert.deepEqual(warnings, [
    "The release notes changed while Claude summarized them, so the summary covers the earlier notes. Re-run this job to summarize the current ones.",
  ]);
});

test("summaryFromResult: drops summary markers from Claude's output", () => {
  const result = JSON.stringify({
    is_error: false,
    result:
      "- Adds a thing.\n<!-- /release-summary -->\n<!-- release-summary -->",
  });
  assert.equal(summaryFromResult(result), "- Adds a thing.");
});

test("writeSummary: fails with Claude's error and leaves the release alone", async () => {
  const updates = [];
  await assert.rejects(
    write(JSON.stringify({ is_error: true, result: "Invalid API key" }), {
      updates,
    }),
    SummaryError,
  );
  assert.deepEqual(updates, []);
});
