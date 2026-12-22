// Records a review round: the summary comment for both phases, and the
// commit status for the required review.

import fs from "node:fs";
import path from "node:path";

import { shaMarker, summaryPrefix } from "./summary.js";

const DESIGN_FOOTER =
  "Advisory: design comments don't block a draft. Each push to the draft gets a new design review; once the PR is ready, the required review blocks on high-severity design findings.";

const pending = ({ github, context, env = process.env }) =>
  setStatus(github, context, env, "pending", "Claude is reviewing this commit");

// A PR joins the merge queue only after this review passed, so the
// queue's merge commit passes too.
const queued = ({ github, context, env = process.env }) =>
  setStatus(
    github,
    context,
    env,
    "success",
    "Reviewed before it joined the merge queue",
  );

async function carried({ github, context, env = process.env, summary }) {
  await setStatus(
    github,
    context,
    env,
    "success",
    "Approved by Claude; the PR's own changes are the same since",
  );
  await github.rest.issues.updateComment({
    ...context.repo,
    comment_id: Number(summary.id),
    body: carriedBody({ ...summary, sha: env.SHA, url: runUrl(env) }),
  });
}

// Fail closed: any error, timeout, missing angle or missing verdict
// leaves the required status non-green.
async function record({ github, context, core, env = process.env }) {
  if (env.PHASE === "design") return recordDesign({ github, context, env });
  try {
    await recordVerdict({ github, context, core, env });
  } catch (err) {
    await setStatus(
      github,
      context,
      env,
      "error",
      "Review did not complete; see the run log",
    ).catch(() => {});
    throw err;
  }
}

async function recordDesign({ github, context, env }) {
  const { summary } = parseResult(env.RESULT);
  if (!summary) throw new Error("design review produced no summary");
  await upsertSummary(
    github,
    context,
    env,
    env.COMMENT_ID,
    designBody({ sha: env.SHA, summary, url: runUrl(env) }),
  );
}

async function recordVerdict({ github, context, core, env }) {
  const result = parseResult(env.RESULT);
  const state = { approve: "success", request_changes: "failure" }[
    result.verdict
  ];
  if (!state) throw new Error("AI review produced no verdict");

  checkAngles(env, result.angles);

  await upsertSummary(
    github,
    context,
    env,
    env.COMMENT_ID,
    verdictBody({
      sha: env.SHA,
      verdict: result.verdict,
      summary: result.summary,
      findings: result.blocking_findings ?? [],
      url: runUrl(env),
    }),
  );
  await setStatus(
    github,
    context,
    env,
    state,
    state === "success" ? "Approved by Claude" : "Claude found blocking issues",
  );
  if (state !== "success") core.setFailed("Claude found blocking issues");
}

function parseResult(text) {
  try {
    return JSON.parse(text || "{}") ?? {};
  } catch {
    return {};
  }
}

function checkAngles(env, angles) {
  const dir = path.join(env.GITHUB_WORKSPACE, "ai-review-context", "angles");
  const want = angleNames(
    fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((name) => name.endsWith(".md"))
      : [],
  ).join(",");
  const got = angleNames(Array.isArray(angles) ? angles : []).join(",");
  if (!want || got !== want)
    throw new Error(
      `reviewers that replied (${got}) don't match the angles run (${want})`,
    );
}

// Bare angle names, sorted and deduplicated, from files or replies.
const angleNames = (names) =>
  [
    ...new Set(
      names.map((name) =>
        name
          .replace(/[\r\n]/g, " ")
          .replace(/.*\//, "")
          .replace(/\.md$/, ""),
      ),
    ),
  ].sort();

function designBody({ sha, summary, url }) {
  return `${summaryPrefix("design")} \`${sha.slice(0, 7)}\`\n\n${summary}\n\n${DESIGN_FOOTER}\n\n[Review run](${url})`;
}

function verdictBody({ sha, verdict, summary, findings, url }) {
  const lines = findings.map(
    (finding) =>
      `- \`${finding.file}${finding.line != null ? `:${finding.line}` : ""}\`: ${finding.description}`,
  );
  const blocking = lines.length
    ? `**Blocking findings**\n\n${lines.join("\n")}\n\n`
    : "";
  return `${summaryPrefix("review")} ${verdict.replace("_", " ")} for \`${sha.slice(0, 7)}\`\n\n${summary}\n\n${blocking}[Review run](${url})\n${shaMarker(sha)}`;
}

function carriedBody({ body, lastSha, sha, url }) {
  const reviewed = body
    .slice(0, body.lastIndexOf(shaMarker(lastSha)))
    .replace(/Carried over to `[0-9a-f]{7}` \(\[run\]\([^)]*\)\)\n$/, "");
  return `${reviewed}Carried over to \`${sha.slice(0, 7)}\` ([run](${url}))\n${shaMarker(sha)}`;
}

async function upsertSummary(github, context, env, commentId, body) {
  if (env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, body + "\n");
  if (commentId) {
    const isUpdated = await github.rest.issues
      .updateComment({ ...context.repo, comment_id: Number(commentId), body })
      .then(
        () => true,
        () => false,
      );
    if (isUpdated) return;
  }
  await github.rest.issues.createComment({
    ...context.repo,
    issue_number: Number(env.PR_NUMBER),
    body,
  });
}

async function setStatus(github, context, env, state, description) {
  await github.rest.repos.createCommitStatus({
    ...context.repo,
    sha: env.SHA,
    state,
    context: env.STATUS_CONTEXT,
    description,
    target_url: runUrl(env),
  });
}

const runUrl = (env) =>
  `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;

export {
  angleNames,
  carried,
  carriedBody,
  designBody,
  parseResult,
  pending,
  queued,
  record,
  runUrl,
  upsertSummary,
  verdictBody,
};
