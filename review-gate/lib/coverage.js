import path from "node:path";

const COVGATE = ".covgate";
const LOWEST_MIN_COVERAGE = 80;

const MIN_COVERAGE_READERS = {
  "gotools.yaml": readYaml,
  "rusttools.toml": readToml,
  "pytools.toml": readToml,
  "tstools.json": (text) => JSON.parse(text).min_coverage,
};

async function findLoweredCoverage({ git, files, base, sha }) {
  const commits = { git, base, sha };
  for (const file of files) {
    const lowered = await checkFile(commits, file);
    if (lowered) return lowered;
  }
  return null;
}

async function checkFile(commits, file) {
  const oldName = file.previous_filename ?? file.filename;
  const covgate = await checkCovgate(commits, oldName, file.filename);
  if (covgate) return covgate;
  const oldConfig = await checkMinCoverage(commits, oldName);
  return oldConfig ?? checkMinCoverage(commits, file.filename);
}

async function checkCovgate({ git, base, sha }, oldName, newName) {
  if (path.basename(oldName) !== COVGATE) return null;
  const before = await readFile(git, base, oldName);
  if (before === null) return null;
  if (await isDeleted({ git, sha }, oldName, newName))
    return { name: oldName, action: "Deletes" };
  const after = await readFile(git, sha, newName);
  return isLower(toPercent(after), toPercent(before))
    ? { name: newName, action: "Lowers the coverage minimum in" }
    : null;
}

async function isDeleted({ git, sha }, oldName, newName) {
  if (!(await exists(git, sha, newName))) return true;
  if (oldName === newName) return false;
  if (path.basename(newName) !== COVGATE) return true;
  return exists(git, sha, path.dirname(oldName));
}

async function checkMinCoverage({ git, base, sha }, name) {
  const file = path.basename(name);
  if (!Object.hasOwn(MIN_COVERAGE_READERS, file)) return null;
  const read = MIN_COVERAGE_READERS[file];
  const before = minCoverage(read, await readFile(git, base, name));
  const after = minCoverage(read, await readFile(git, sha, name));
  return isLower(after, before)
    ? { name, action: "Lowers `min_coverage` in" }
    : null;
}

function minCoverage(read, text) {
  if (text === null) return LOWEST_MIN_COVERAGE;
  try {
    return toPercent(read(text) ?? LOWEST_MIN_COVERAGE);
  } catch {
    return NaN;
  }
}

function readToml(text) {
  const source = withoutComments(text);
  const value = readKey(source, /^\s*["']?min_coverage["']?\s*=(.*)$/);
  const inTable = /^\s*\[/m.test(source.split("min_coverage")[0]);
  return value !== null && inTable ? NaN : value;
}

function readYaml(text) {
  return readKey(withoutComments(text), /^["']?min_coverage["']?\s*:(.*)$/);
}

const withoutComments = (text) => text.replace(/#.*/g, "");

function readKey(source, pattern) {
  const lines = source
    .split(/\r?\n/)
    .filter((line) => line.includes("min_coverage"));
  if (lines.length === 0) return null;
  if (lines.length > 1) return NaN;
  return lines[0].match(pattern)?.[1] ?? NaN;
}

function toPercent(value) {
  const text = String(value).trim();
  return text === "" ? NaN : Number(text);
}

const isLower = (after, before) => !(after >= before);

const readFile = async (git, commit, name) =>
  (await exists(git, commit, name)) ? git(["show", `${commit}:${name}`]) : null;

const exists = async (git, commit, name) =>
  (await git(["ls-tree", "--name-only", commit, "--", name])) !== "";

export { findLoweredCoverage };
