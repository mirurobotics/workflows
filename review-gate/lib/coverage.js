import path from "node:path";

const COVGATE = ".covgate";
const DEFAULT_MIN_COVERAGE = 80;

const MIN_COVERAGE_READERS = {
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
  for (const name of new Set([oldName, file.filename])) {
    const config = await checkMinCoverage(commits, name);
    if (config) return config;
  }
  return null;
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
  if (text === null) return DEFAULT_MIN_COVERAGE;
  try {
    return toPercent(read(text) ?? DEFAULT_MIN_COVERAGE);
  } catch {
    return NaN;
  }
}

function readToml(text) {
  const source = text.replace(/#.*/g, "");
  const beforeKey = source.split("min_coverage")[0];
  if (beforeKey === source) return null;
  if (/^\s*\[/m.test(beforeKey)) return NaN;
  const lines = source.split(/\r?\n/);
  const keys = lines.filter((line) => line.includes("min_coverage"));
  if (keys.length > 1) return NaN;
  return keys[0].match(/^\s*["']?min_coverage["']?\s*=(.*)$/)?.[1] ?? NaN;
}

function toPercent(value) {
  const text = String(value).trim();
  return text === "" ? NaN : Number(text);
}

const isLower = (after, before) => !(after >= before);

async function readFile(git, commit, name) {
  const entry = await treeEntry(git, commit, name);
  if (entry === "") return null;
  return entry.startsWith("100") ? git(["show", `${commit}:${name}`]) : NaN;
}

const exists = async (git, commit, name) =>
  (await treeEntry(git, commit, name)) !== "";

const treeEntry = (git, commit, name) => git(["ls-tree", commit, "--", name]);

export { findLoweredCoverage };
