// Collects what the review reads: the PR description and diff, earlier
// review rounds, the summary comment to edit and the head it last
// reviewed. Run here so Claude never gets a token that can post statuses.
// Returns the PR's files and the delta's diff and files (null when
// reviewing the whole PR).
// Throws on any error: missing context would quietly weaken the review.

import fs from "node:fs";
import path from "node:path";

import { changes, gitClient, isAncestor, mergeBase } from "./diff.js";
import { lastReviewedSha, summaryPrefix } from "./summary.js";

async function collect({
  github,
  context,
  core,
  exec,
  env = process.env,
  git,
}) {
  const { owner, repo } = context.repo;
  const pull = context.payload.pull_request;
  const dir = path.join(env.GITHUB_WORKSPACE, "ai-review-context");
  const history = path.join(env.GITHUB_WORKSPACE, "ai-review-history");
  fs.mkdirSync(history, { recursive: true });

  git ??= gitClient({ exec, cwd: path.join(env.GITHUB_WORKSPACE, "pr-head") });
  const { base, files } = await writePullContext({
    git,
    dir,
    pull,
    sha: env.SHA,
  });

  const comments = await fetchAndWriteHistory(github, {
    owner,
    repo,
    number: pull.number,
    history,
  });

  const summary = findSummary(comments, summaryPrefix(env.PHASE));
  core.setOutput("comment_id", summary.id);

  const delta = await deltaSinceLastReview({
    git,
    phase: env.PHASE,
    lastSha: summary.lastSha,
    sha: env.SHA,
    base,
  });
  if (delta !== null) {
    fs.writeFileSync(path.join(history, "delta.diff"), delta.diff);
    fs.writeFileSync(path.join(dir, "delta.diff"), delta.diff);
    core.info(`Reviewing changes since ${summary.lastSha.slice(0, 7)}`);
  } else {
    core.info("Reviewing the whole PR");
  }
  return { files, delta };
}

async function writePullContext({ git, dir, pull, sha }) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "pr-description.md"),
    `# ${pull.title}\n\n${pull.body ?? ""}\n`,
  );
  const base = await mergeBase(git, pull.base.sha, sha);
  const { diff, files } = await changes(git, {
    from: base,
    to: sha,
    attrs: base,
  });
  fs.writeFileSync(path.join(dir, "pr.diff"), diff);
  return { base, files };
}

async function fetchAndWriteHistory(github, { owner, repo, number, history }) {
  const resolved = await resolvedThreads(github, owner, repo, number);
  const threads = await github.paginate(github.rest.pulls.listReviewComments, {
    owner,
    repo,
    pull_number: number,
    per_page: 100,
  });
  fs.writeFileSync(
    path.join(history, "review-threads.md"),
    renderThreads(threads, resolved),
  );
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: number,
    per_page: 100,
  });
  fs.writeFileSync(
    path.join(history, "conversation.md"),
    renderConversation(comments),
  );
  return comments;
}

async function resolvedThreads(github, owner, repo, number) {
  const query = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        reviewThreads(first: 100, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          nodes { isResolved comments(first: 1) { nodes { databaseId } } }
        }
      }
    }
  }`;
  const resolved = {};
  let cursor = null;
  do {
    const page = (await github.graphql(query, { owner, repo, number, cursor }))
      .repository.pullRequest.reviewThreads;
    for (const thread of page.nodes)
      resolved[String(thread.comments.nodes[0]?.databaseId ?? null)] =
        thread.isResolved;
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);
  return resolved;
}

// Inline threads, oldest first, each marked outdated or resolved.
// resolved maps a thread's first comment id to whether it's resolved.
function renderThreads(comments, resolved) {
  const threads = new Map();
  for (const comment of [...comments].sort(
    (a, b) => (a.in_reply_to_id ?? a.id) - (b.in_reply_to_id ?? b.id),
  )) {
    const key = comment.in_reply_to_id ?? comment.id;
    if (!threads.has(key)) threads.set(key, []);
    threads.get(key).push(comment);
  }
  const byTime = (a, b) =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
  return [...threads.values()]
    .map((thread) => thread.sort(byTime))
    .sort((a, b) => byTime(a[0], b[0]))
    .map((thread) => {
      const root = thread[0];
      let where;
      if (root.subject_type === "file") where = " (file comment)";
      else if (root.line) where = `:${root.line}`;
      else where = `:${root.original_line} (outdated)`;
      const state = resolved[String(root.id)] ? " (resolved)" : "";
      const replies = thread.map(
        (comment) =>
          `**${login(comment)}** (${comment.author_association}, ${comment.created_at}):\n\n${quote(comment.body)}`,
      );
      return `## ${withoutLineBreaks(root.path)}${where}${state} at ${root.original_commit_id.slice(0, 7)}\n\n${replies.join("\n\n")}\n\n`;
    })
    .join("");
}

const withoutLineBreaks = (text) => text.replace(/[\r\n]/g, " ");

// The PR conversation (issue comments), oldest first.
function renderConversation(comments) {
  return comments
    .map(
      (comment) =>
        `## ${login(comment)} (${comment.author_association}, ${comment.created_at})\n\n${quote(comment.body)}\n\n`,
    )
    .join("");
}

// Quotes untrusted text with "> " so it can't pass for the surrounding
// structure.
const quote = (body) =>
  body
    ? body
        .split("\n")
        .map((line) => "> " + line)
        .join("\n")
    : "";

// The summary comment with this prefix, which each round edits, and the
// head it last reviewed.
function findSummary(comments, prefix) {
  const mine = comments.filter((comment) => isSummary(comment, prefix));
  const summary = mine[mine.length - 1];
  if (!summary) return { id: "", lastSha: "", body: "" };
  return {
    id: String(summary.id),
    lastSha: lastReviewedSha(summary.body),
    body: summary.body,
  };
}

function isSummary(comment, prefix) {
  if (login(comment) !== "github-actions[bot]") return false;
  return (comment.body ?? "").startsWith(prefix);
}

const login = (comment) => comment.user?.login ?? "null";

async function deltaSinceLastReview({ git, phase, lastSha, sha, base }) {
  if (!lastSha || phase !== "review") return null;
  if (!(await isAncestor(git, lastSha, sha))) return null;
  return changes(git, { from: lastSha, to: sha, attrs: base });
}

export {
  collect,
  findSummary,
  quote,
  renderConversation,
  renderThreads,
  writePullContext,
};
