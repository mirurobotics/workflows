import assert from "node:assert/strict";

import { check } from "./check.js";

const ISSUE_URL = "https://linear.app/mirurobotics/issue/ENG-1";
const LINK = `Closes [ENG-1](${ISSUE_URL})`;

function rendered(href, text) {
  return `<p>Closes <a href="${href}" rel="nofollow">${text}</a></p>`;
}

const LINK_HTML = rendered(ISSUE_URL, "ENG-1");
const NO_OTHER_CHECKS = { maxChars: 0, requireLinearIssue: false };

function run(
  body,
  {
    fetchFails = false,
    status = 404,
    labels = [],
    maxChars = 10,
    maxLines = 0,
    git,
    requireLinearIssue = true,
    requireTaskLabel = true,
    html,
    ...fields
  } = {},
) {
  const out = { info: [], warning: [], failed: [], rendered: [] };
  const core = {
    info: (message) => out.info.push(message),
    warning: (message) => out.warning.push(message),
    setFailed: (message) => out.failed.push(message),
  };
  const github = {
    rest: {
      pulls: {
        get: async () => {
          if (fetchFails) throw Object.assign(new Error("failed"), { status });
          return { data: pr({ ...fields, labels, body }) };
        },
      },
      markdown: {
        render: async ({ text }) => {
          out.rendered.push(text);
          return { data: html ?? `<p>${text}</p>` };
        },
      },
    },
  };
  const context = {
    repo: { owner: "o", repo: "r" },
    payload: {
      pull_request: pr({
        ...fields,
        ...(fetchFails ? { body } : { body: "stale", title: "stale" }),
      }),
    },
  };
  return check({
    github,
    context,
    core,
    exec: fakeExec(git),
    prPath: "pr",
    maxChars,
    maxLines,
    requireLinearIssue,
    requireTaskLabel,
  }).then(() => out);
}

function fakeExec(git) {
  return {
    getExecOutput: async (command, args, { cwd }) => {
      assert.equal(command, "git");
      assert.equal(cwd, "pr");
      return { exitCode: 0, stdout: await git(args), stderr: "" };
    },
  };
}

function pr(fields) {
  return {
    number: 1,
    title: "feat: a thing",
    user: { type: "User" },
    base: { ref: "main" },
    head: { ref: "feat/a-thing" },
    labels: [],
    body: "",
    ...fields,
  };
}

export { ISSUE_URL, LINK, LINK_HTML, NO_OTHER_CHECKS, rendered, run };
