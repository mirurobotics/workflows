import assert from "node:assert/strict";
import test from "node:test";

import { findLoweredCoverage } from "./coverage.js";

function find({ before, after, files }) {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return findLoweredCoverage({
    git: fakeGit({ base: before, head: after }),
    files: files ?? [...names].map((filename) => ({ filename })),
    base: "base",
    sha: "head",
  });
}

function fakeGit(trees) {
  return async (args) => {
    if (args[0] === "show") {
      const [commit, name] = args[1].split(":");
      return trees[commit][name];
    }
    const [commit, , name] = args.slice(2);
    const found = Object.keys(trees[commit]).some(
      (file) => file === name || file.startsWith(`${name}/`),
    );
    return found ? `${name}\n` : "";
  };
}

const moved = [{ previous_filename: "a/.covgate", filename: "b/.covgate" }];

test("a lower or unreadable .covgate is found", async () => {
  for (const after of ["89.9\n", "", "none"]) {
    assert.deepEqual(
      await find({
        before: { "a/.covgate": "90.0\n" },
        after: { "a/.covgate": after },
      }),
      { name: "a/.covgate", action: "Lowers the coverage minimum in" },
    );
  }
});

test("a raised, equal or new .covgate is not found", async () => {
  for (const before of [{ "a/.covgate": "89" }, { "a/.covgate": "90.0" }, {}]) {
    assert.equal(await find({ before, after: { "a/.covgate": "90" } }), null);
  }
});

test("a deleted .covgate is found", async () => {
  assert.deepEqual(await find({ before: { "a/.covgate": "90" }, after: {} }), {
    name: "a/.covgate",
    action: "Deletes",
  });
});

test("a .covgate that moves with its folder is found only when lowered", async () => {
  const before = { "a/.covgate": "90", "a/a.go": "" };
  const move = (covgate) =>
    find({
      before,
      after: { "b/.covgate": covgate, "b/a.go": "" },
      files: moved,
    });
  assert.equal(await move("90"), null);
  assert.deepEqual(await move("80"), {
    name: "b/.covgate",
    action: "Lowers the coverage minimum in",
  });
});

test("a .covgate that leaves its folder behind counts as deleted", async () => {
  assert.deepEqual(
    await find({
      before: { "a/.covgate": "90", "a/a.go": "" },
      after: { "b/.covgate": "90", "a/a.go": "" },
      files: moved,
    }),
    { name: "a/.covgate", action: "Deletes" },
  );
});

test("a .covgate renamed to another name counts as deleted", async () => {
  assert.deepEqual(
    await find({
      before: { "a/.covgate": "90" },
      after: { "b/old": "90" },
      files: [{ previous_filename: "a/.covgate", filename: "b/old" }],
    }),
    { name: "a/.covgate", action: "Deletes" },
  );
});

const CONFIGS = {
  "gotools.yaml": (min) => `min_coverage: ${min} # floor\nlint:\n  paths: a\n`,
  "rusttools.toml": (min) => `min_coverage = ${min} # floor\n[labels]\na = 1\n`,
  "pytools.toml": (min) => `min_coverage = ${min}\n`,
  "tstools.json": (min) => `{ "min_coverage": ${min} }`,
};

test("a lower min_coverage is found in each config file, in any folder", async () => {
  for (const [file, config] of Object.entries(CONFIGS)) {
    const name = `tools/${file}`;
    const change = (before, after) =>
      find({
        before: { [name]: config(before) },
        after: { [name]: config(after) },
      });
    assert.deepEqual(await change(90, 85.5), {
      name,
      action: "Lowers `min_coverage` in",
    });
    assert.equal(await change(85.5, 90), null, file);
    assert.equal(await change(90, 90), null, file);
  }
});

test("a missing min_coverage or config file counts as the tools' default of 80", async () => {
  for (const [name, config] of Object.entries(CONFIGS)) {
    const empty = name.endsWith(".json") ? "{}" : "";
    for (const without of [{}, { [name]: empty }]) {
      const lowered = await find({
        before: { [name]: config(90) },
        after: without,
      });
      assert.equal(lowered?.name, name);
      assert.equal(
        await find({ before: { [name]: config(80) }, after: without }),
        null,
      );
      assert.equal(
        await find({ before: without, after: { [name]: config(80) } }),
        null,
      );
    }
  }
});

test("a min_coverage that can't be read is found", async () => {
  for (const [name, text] of [
    ["gotools.yaml", "{ min_coverage: 95 }\n"],
    ["gotools.yaml", "min_coverage: 95\nmin_coverage: 80\n"],
    ["rusttools.toml", "[labels]\nmin_coverage = 95\n"],
    ["rusttools.toml", 'a = [\n  ["b"],\n]\nmin_coverage = 95\n'],
    ["tstools.json", "{"],
  ]) {
    const lowered = await find({
      before: { [name]: CONFIGS[name](80) },
      after: { [name]: text },
    });
    assert.equal(lowered?.name, name, text);
  }
});

test("a comment about min_coverage doesn't count as setting it", async () => {
  for (const name of ["gotools.yaml", "rusttools.toml"]) {
    const comment = "# min_coverage defaults to 80\n";
    assert.equal(
      await find({ before: { [name]: "" }, after: { [name]: comment } }),
      null,
    );
  }
});

test("a renamed config file is compared under its old name", async () => {
  const lowered = await find({
    before: { "rusttools.toml": "min_coverage = 90\n" },
    after: { "old.toml": "min_coverage = 90\n" },
    files: [{ previous_filename: "rusttools.toml", filename: "old.toml" }],
  });
  assert.equal(lowered?.name, "rusttools.toml");
});
