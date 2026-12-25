import path from "node:path";

const COVGATE = ".covgate";
const LOWEST_MIN_COVERAGE = 80;

const MIN_COVERAGE_READERS = {
  "gotools.yaml": (text) =>
    readKey(text, /^(?:min_coverage|"min_coverage"|'min_coverage')\s*:(.*)$/gm),
  "rusttools.toml": readToml,
  "pytools.toml": readToml,
  "tstools.json": (text) => JSON.parse(text).min_coverage,
};

async function findLoweredCoverage({ git, files, base, sha }) {
  const commits = { git, base, sha };
  for (const file of files) {
    const oldName = file.previous_filename ?? file.filename;
    if (path.basename(oldName) === COVGATE) {
      const lowered = await checkCovgate(commits, oldName, file.filename);
      if (lowered) return lowered;
    }
    for (const name of new Set([oldName, file.filename])) {
      const lowered = await checkMinCoverage(commits, name);
      if (lowered) return lowered;
    }
  }
  return null;
}

async function checkCovgate({ git, base, sha }, oldName, newName) {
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
  const movedWithFolder =
    path.basename(newName) === COVGATE &&
    !(await exists(git, sha, path.dirname(oldName)));
  return !movedWithFolder;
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
  const topLevel = text.split(/^\s*\[/m)[0];
  return readKey(
    topLevel,
    /^\s*(?:min_coverage|"min_coverage"|'min_coverage')\s*=(.*)$/gm,
  );
}

function readKey(text, pattern) {
  const values = [...text.matchAll(pattern)].map((match) => match[1]);
  if (values.length > 1) return NaN;
  if (values.length === 1) return values[0].replace(/#.*/, "");
  return text.includes("min_coverage") ? NaN : null;
}

function toPercent(value) {
  const text = String(value).trim();
  return text === "" ? NaN : Number(text);
}

const isLower = (after, before) => !(after >= before);

const exists = async (git, commit, name) =>
  (await git(["ls-tree", "--name-only", commit, "--", name])) !== "";

const readFile = async (git, commit, name) =>
  (await exists(git, commit, name)) ? git(["show", `${commit}:${name}`]) : null;

export { findLoweredCoverage };
