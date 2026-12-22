import path from "node:path";

import { findSummary } from "./collect.js";
import { gitClient, isAncestor, ownChanges } from "./diff.js";
import { carried } from "./record.js";
import { summaryPrefix } from "./summary.js";

async function didCarry({
  github,
  context,
  core,
  exec,
  env = process.env,
  git,
}) {
  if (env.PHASE !== "review" || context.payload.action !== "synchronize")
    return false;
  try {
    const pull = context.payload.pull_request;
    const comments = await github.paginate(github.rest.issues.listComments, {
      ...context.repo,
      issue_number: pull.number,
      per_page: 100,
    });
    const summary = findSummary(comments, summaryPrefix("review"));
    git ??= gitClient({
      exec,
      cwd: path.join(env.GITHUB_WORKSPACE, "pr-head"),
    });
    if (
      !(await hasSameChanges(git, {
        base: pull.base.sha,
        lastSha: summary.lastSha,
        sha: env.SHA,
      }))
    )
      return false;
    const approval = await findApproval(github, context, env, summary.lastSha);
    if (!approval) return false;
    if (
      await hasReviewCommentsSince(github, context, pull, approval.created_at)
    )
      return false;
    await carried({ github, context, env, summary });
    core.info(
      `The PR's changes are the ones approved at ${summary.lastSha.slice(0, 7)}; the approval carries over`,
    );
    return true;
  } catch (err) {
    core.warning(`Reviewing in full: ${err.message}`);
    return false;
  }
}

async function hasSameChanges(git, { base, lastSha, sha }) {
  if (!lastSha || lastSha === sha) return false;
  if (!(await isAncestor(git, lastSha, sha))) return false;
  const reviewed = await ownChanges(git, base, lastSha);
  return reviewed === (await ownChanges(git, base, sha));
}

async function findApproval(github, context, env, sha) {
  const { data } = await github.rest.repos.listCommitStatusesForRef({
    ...context.repo,
    ref: sha,
    per_page: 100,
  });
  const newest = data.find((status) => status.context === env.STATUS_CONTEXT);
  if (newest?.state !== "success") return null;
  return newest.creator?.login === "github-actions[bot]" ? newest : null;
}

async function hasReviewCommentsSince(github, context, pull, since) {
  const { data } = await github.rest.pulls.listReviewComments({
    ...context.repo,
    pull_number: pull.number,
    since,
    per_page: 1,
  });
  return data.length > 0;
}

export { didCarry };
