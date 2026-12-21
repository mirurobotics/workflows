import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import path from "node:path";
import test from "node:test";

const ENV = {
  INPUT_APPLICATION: "Backend",
  INPUT_VERSION: "v1.2.3",
  INPUT_RESULTS: "success",
  GITHUB_SERVER_URL: "https://github.com",
  GITHUB_REPOSITORY: "example/repo",
  GITHUB_RUN_ID: "1",
};

test("main.js: fails the step with an error annotation when the post fails", () => {
  const run = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "main.js")],
    {
      env: { ...ENV, "INPUT_WEBHOOK-URL": "http://127.0.0.1:1" },
      encoding: "utf8",
    },
  );
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^::error::fetch failed: \S/m);
});

test("main.js: encodes line breaks and percent signs in the error annotation", async (context) => {
  const server = http.createServer((request, response) => {
    response.writeHead(400);
    response.end("bad\n::error::x 100%");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server.close());
  const run = spawn(
    process.execPath,
    [path.join(import.meta.dirname, "main.js")],
    {
      env: {
        ...ENV,
        "INPUT_WEBHOOK-URL": `http://127.0.0.1:${server.address().port}`,
      },
    },
  );
  let stdout = "";
  run.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  const [status] = await once(run, "close");
  assert.equal(status, 1);
  assert.equal(
    stdout,
    "::error::post to Slack failed with 400: bad%0A::error::x 100%25\n",
  );
});
