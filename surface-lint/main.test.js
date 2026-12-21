import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("main.js: exits 1 and names an oversized script", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "surface-lint-"));
  fs.writeFileSync(path.join(dir, "big.sh"), "echo\n".repeat(101));
  fs.writeFileSync(path.join(dir, "list"), "big.sh\n");
  const run = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "main.js"), "size", "list"],
    { cwd: dir, encoding: "utf8" },
  );
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^big\.sh: file is 101 lines/);
});
