import { parseNumstat } from "../ai-review/lib/diff.js";

const GO_GENERATED_HEADER = /^\/\/ Code generated .* DO NOT EDIT\.$/;
const LEADING_COMMENT = /^\s*(\/\/[^\n]*|\/\*[\s\S]*?\*\/)/;
const GENERATED_ATTRIBUTE_VALUES = ["set", "true"];
const CHECK_ATTR_BATCH = 1000;

async function changedLines(git) {
  const numstat = await git([
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "-M",
    "--numstat",
    "-z",
    "HEAD^1",
    "HEAD",
  ]);
  const files = parseNumstat(numstat).filter(
    (file) => file.additions + file.deletions > 0,
  );
  const marked = await markedGenerated(
    git,
    files.map((file) => file.filename),
  );
  let lines = 0;
  for (const file of files) {
    if (
      marked.has(file.filename) ||
      (await hasGeneratedHeader(git, file.filename))
    )
      continue;
    lines += file.additions + file.deletions;
  }
  return lines;
}

async function markedGenerated(git, paths) {
  const marked = new Set();
  for (let start = 0; start < paths.length; start += CHECK_ATTR_BATCH) {
    const batch = paths.slice(start, start + CHECK_ATTR_BATCH);
    const fields = (
      await git(["check-attr", "-z", "linguist-generated", "--", ...batch])
    ).split("\0");
    for (const path of generatedPaths(fields)) marked.add(path);
  }
  return marked;
}

function generatedPaths(fields) {
  const paths = [];
  for (let i = 0; i + 2 < fields.length; i += 3) {
    if (GENERATED_ATTRIBUTE_VALUES.includes(fields[i + 2]))
      paths.push(fields[i]);
  }
  return paths;
}

async function hasGeneratedHeader(git, path) {
  let rest = await blob(git, path);
  for (
    let match = LEADING_COMMENT.exec(rest);
    match;
    match = LEADING_COMMENT.exec(rest)
  ) {
    if (GO_GENERATED_HEADER.test(match[1].trim())) return true;
    rest = rest.slice(match[0].length);
  }
  return false;
}

async function blob(git, path) {
  return git(["cat-file", "blob", `HEAD:${path}`])
    .catch(() => git(["cat-file", "blob", `HEAD^1:${path}`]))
    .catch(() => "");
}

export { changedLines };
