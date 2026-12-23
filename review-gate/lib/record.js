import { findSummary } from "../../ai-review/lib/collect.js";
import {
  parseResult,
  runUrl,
  upsertSummary,
} from "../../ai-review/lib/record.js";

const PREFIX = "### Review gate:";
const NEEDS_HUMAN = "needs human";
const NO_HUMAN = "no human needed";
const UNANSWERED = {
  needs_human: true,
  rule: null,
  reason: "The check gave no usable answer.",
};
const TRIAL =
  "Trial: this comment approves nothing, and a human still reviews every PR.";
const PASSES = "The gate asks for no human review of this PR.";
const WAITS = "This PR waits for a human review.";

async function record({ github, context, core, env = process.env }) {
  const result = parseResult(env.RESULT);
  const isAnswered = isUsable(result);
  if (!isAnswered)
    core.warning("The review gate gave no usable answer; see the Claude step");
  const answer = isAnswered ? result : UNANSWERED;
  const pull = { ...context.repo, issue_number: Number(env.PR_NUMBER) };
  const body = commentBody({
    ...answer,
    sha: env.SHA,
    url: runUrl(env),
    isAutoMerge: env.AUTO_MERGE === "true",
  });
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...pull,
    per_page: 100,
  });
  await upsertSummary(
    github,
    context,
    env,
    findSummary(comments, PREFIX).id,
    body,
  );
  await swapLabel(github, pull, answer.needs_human);
  core.setOutput("needs_human", answer.needs_human);
}

function isUsable({ needs_human: needsHuman, rule, reason }) {
  if (!reason) return false;
  if (needsHuman === true) return true;
  return needsHuman === false && rule === null;
}

async function swapLabel(github, pull, needsHuman) {
  const [added, removed] = needsHuman
    ? [NEEDS_HUMAN, NO_HUMAN]
    : [NO_HUMAN, NEEDS_HUMAN];
  await github.rest.issues
    .removeLabel({ ...pull, name: removed })
    .catch((error) => {
      if (error.status !== 404) throw error;
    });
  await github.rest.issues.addLabels({ ...pull, labels: [added] });
}

function commentBody({
  needs_human: needsHuman,
  rule,
  reason,
  sha,
  url,
  isAutoMerge,
}) {
  const verdict = needsHuman ? NEEDS_HUMAN : NO_HUMAN;
  const cited = rule != null ? ` (rule ${rule})` : "";
  const outcome = needsHuman ? WAITS : PASSES;
  return `${PREFIX} ${verdict} for \`${sha.slice(0, 7)}\`\n\n${reason}${cited}\n\n${isAutoMerge ? outcome : TRIAL}\n\n[Run](${url})`;
}

export { commentBody, record };
