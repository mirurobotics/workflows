import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  capFileDiffs,
  changes,
  isAncestor,
  mergeBase,
  parseNumstat,
} from "./diff.js";

function repoWithChanges() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "diff-"));
  const run = (...args) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  run("init", "-q");
  run("config", "user.email", "t@example.com");
  run("config", "user.name", "T");
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  };
  writeBaseFiles(write);
  run("add", "-A");
  run("commit", "-qm", "base");
  const base = run("rev-parse", "HEAD").trim();

  writeHeadFiles({ dir, run, write });
  run("add", "-A");
  run("commit", "-qm", "head");
  const head = run("rev-parse", "HEAD").trim();
  return { git: async (args) => run(...args), base, head };
}

function writeBaseFiles(write) {
  write("keep.txt", "a\nb\n");
  write("gone.txt", "bye\n");
  write("old-name.txt", "same content that stays\nacross the rename\n");
  write("hidden.txt", "secret: old\n");
}

function writeHeadFiles({ dir, run, write }) {
  write("keep.txt", "a\nB\n");
  write("new.txt", "hi\n");
  fs.rmSync(path.join(dir, "gone.txt"));
  run("mv", "old-name.txt", "new-name.txt");
  write("image.bin", Buffer.from([0, 1, 2, 0, 255]));
  write(
    "big.txt",
    "x".repeat(100) + "\n".repeat(1) + ("y".repeat(99) + "\n").repeat(6000),
  );
  write(".gitattributes", "hidden.txt -diff\n");
  write("hidden.txt", "secret: new\n");
}

test("mergeBase and isAncestor follow the commit graph", async () => {
  const { git, base, head } = await repoWithChanges();
  assert.equal(await mergeBase(git, base, head), base);
  assert.equal(await isAncestor(git, base, head), true);
  assert.equal(await isAncestor(git, head, base), false);
  assert.equal(await isAncestor(git, "f".repeat(40), head), false);
});

test("changes diffs every kind of file change with real headers", async () => {
  const { git, base, head } = await repoWithChanges();
  const { diff, files } = await changes(git, {
    from: base,
    to: head,
    attrs: base,
  });

  assert.match(
    diff,
    /^diff --git a\/keep\.txt b\/keep\.txt\n.*\n--- a\/keep\.txt\n\+\+\+ b\/keep\.txt\n@@ .* @@\n a\n-b\n\+B\n/m,
  );
  assert.match(
    diff,
    /^diff --git a\/new\.txt b\/new\.txt\nnew file mode 100644\n/m,
  );
  assert.match(
    diff,
    /^diff --git a\/gone\.txt b\/gone\.txt\ndeleted file mode 100644\n/m,
  );
  assert.match(diff, /^rename from old-name\.txt\nrename to new-name\.txt\n/m);
  assert.match(diff, /^Binary files \/dev\/null and b\/image\.bin differ\n/m);
  assert.match(diff, /^-secret: old\n\+secret: new\n/m);
  assert.match(
    diff,
    /^diff --git a\/big\.txt b\/big\.txt\nnew file mode 100644\n(?:.*\n){3}\(diff over 500 KB left out; compare the file yourself if it matters\)\n/m,
  );
  assert.ok(Buffer.byteLength(diff) < 100 * 1024);

  const byName = Object.fromEntries(files.map((file) => [file.filename, file]));
  assert.deepEqual(byName["keep.txt"], {
    filename: "keep.txt",
    additions: 1,
    deletions: 1,
  });
  assert.deepEqual(byName["new-name.txt"], {
    filename: "new-name.txt",
    previous_filename: "old-name.txt",
    additions: 0,
    deletions: 0,
  });
  assert.deepEqual(byName["image.bin"], {
    filename: "image.bin",
    additions: 0,
    deletions: 0,
  });
  assert.equal(byName["gone.txt"].deletions, 1);
  assert.equal(byName["big.txt"].additions, 6001);
  assert.equal(files.length, 8);
});

test("changes with the head's attributes would hide the change", async () => {
  const { git, base, head } = await repoWithChanges();
  const { diff } = await changes(git, { from: base, to: head, attrs: head });
  assert.match(
    diff,
    /^Binary files a\/hidden\.txt and b\/hidden\.txt differ\n/m,
  );
});

test("parseNumstat reads renames, binaries and names with tabs", () => {
  assert.deepEqual(
    parseNumstat(
      "3\t1\ta\tb.go\0-\t-\tlogo.png\0" + "0\t0\t\0old\tname\0new name\0",
    ),
    [
      { filename: "a\tb.go", additions: 3, deletions: 1 },
      { filename: "logo.png", additions: 0, deletions: 0 },
      {
        filename: "new name",
        previous_filename: "old\tname",
        additions: 0,
        deletions: 0,
      },
    ],
  );
  assert.deepEqual(parseNumstat(""), []);
});

test("capFileDiffs leaves small diffs and the empty diff alone", () => {
  const small = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+y\n";
  assert.equal(capFileDiffs(small + small), small + small);
  assert.equal(capFileDiffs(""), "");
});
