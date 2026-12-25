import assert from "node:assert/strict";
import test from "node:test";

import { findLoweredCoverage } from "./coverage.js";

function find({ before, after, files, links = [] }) {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return findLoweredCoverage({
    git: fakeGit({ base: before, head: after }, links),
    files: files ?? [...names].map((filename) => ({ filename })),
    base: "base",
    sha: "head",
  });
}

function fakeGit(trees, links) {
  return async (args) => {
    if (args[0] === "show") {
      const [commit, name] = args[1].split(":");
      return trees[commit][name];
    }
    const [, commit, , name] = args;
    if (name in trees[commit]) {
      const mode = links.includes(`${commit}:${name}`) ? "120000" : "100644";
      return `${mode} blob 0\t${name}\n`;
    }
    const names = Object.keys(trees[commit]);
    const isFolder = names.some((file) => file.startsWith(`${name}/`));
    return isFolder ? `040000 tree 0\t${name}\n` : "";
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
    ["pytools.toml", "min_coverage = 95\nmin_coverage = 80\n"],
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
  assert.equal(
    await find({
      before: { "rusttools.toml": "" },
      after: { "rusttools.toml": "# min_coverage defaults to 80\n" },
    }),
    null,
  );
});

test("a quoted min_coverage key is read", async () => {
  for (const key of ['"min_coverage"', "'min_coverage'"]) {
    const change = (after) =>
      find({
        before: { "pytools.toml": `${key} = 90\n` },
        after: { "pytools.toml": `${key} = ${after}\n` },
      });
    assert.equal(await change(90), null);
    assert.equal((await change(85))?.name, "pytools.toml");
  }
});

test("a link counts as unreadable", async () => {
  for (const [name, text] of [
    ["a/.covgate", "90"],
    ["rusttools.toml", ""],
  ]) {
    const lowered = await find({
      before: { [name]: text },
      after: { [name]: text },
      links: [`head:${name}`],
    });
    assert.equal(lowered?.name, name);
  }
});

test("every changed file is checked", async () => {
  const lowered = await find({
    before: { "a/.covgate": "90", "b/.covgate": "90" },
    after: { "a/.covgate": "95", "b/.covgate": "85" },
  });
  assert.equal(lowered?.name, "b/.covgate");
});

test("a renamed config file is compared under its old name", async () => {
  const lowered = await find({
    before: { "rusttools.toml": "min_coverage = 90\n" },
    after: { "old.toml": "min_coverage = 90\n" },
    files: [{ previous_filename: "rusttools.toml", filename: "old.toml" }],
  });
  assert.equal(lowered?.name, "rusttools.toml");
});

test("a file renamed to a config file is compared under its new name", async () => {
  const lowered = await find({
    before: { "old.toml": "min_coverage = 70\n" },
    after: { "rusttools.toml": "min_coverage = 70\n" },
    files: [{ previous_filename: "old.toml", filename: "rusttools.toml" }],
  });
  assert.equal(lowered?.name, "rusttools.toml");
});
