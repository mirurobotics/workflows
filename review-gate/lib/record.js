import { findSummary } from "../../ai-review/lib/collect.js";
import {
  parseResult,
  runUrl,
  upsertSummary,
} from "../../ai-review/lib/record.js";

const PREFIX = "### Review gate:";
const UNANSWERED = {
  needs_human: true,
  rule: null,
  reason: "The check gave no usable answer.",
};
const FOOTER =
  "Trial: this comment approves nothing, and a human still reviews every PR.";

async function record({ github, context, core, env = process.env }) {
  const result = parseResult(env.RESULT);
  const isAnswered = isUsable(result);
  if (!isAnswered)
    core.warning("The review gate gave no usable answer; see the Claude step");
  const body = commentBody({
    ...(isAnswered ? result : UNANSWERED),
    sha: env.SHA,
    url: runUrl(env),
  });
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...context.repo,
    issue_number: Number(env.PR_NUMBER),
    per_page: 100,
  });
  await upsertSummary(
    github,
    context,
    env,
    findSummary(comments, PREFIX).id,
    body,
  );
}

function isUsable({ needs_human: needsHuman, rule, reason }) {
  if (!reason) return false;
  if (needsHuman === true) return true;
  return needsHuman === false && rule === null;
}

function commentBody({ needs_human: needsHuman, rule, reason, sha, url }) {
  const verdict = needsHuman ? "human needed" : "human not needed";
  const cited = rule != null ? ` (rule ${rule})` : "";
  return `${PREFIX} ${verdict} for \`${sha.slice(0, 7)}\`\n\n${reason}${cited}\n\n${FOOTER}\n\n[Run](${url})`;
}

export { commentBody, record };
