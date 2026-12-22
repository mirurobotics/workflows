const LIMIT = 100;

class UsageError extends Error {}

function main([command, listFile, ignore = ""], read, print) {
  const scripts = read(listFile).split("\n").filter(Boolean);
  if (command === "select") {
    selectScripts(scripts, ignore).forEach((script) => print(script));
    return 0;
  }
  if (command === "size") {
    const errors = oversized(scripts, read);
    errors.forEach((error) => print(error));
    return errors.length ? 1 : 0;
  }
  throw new UsageError(`unknown command: ${command}`);
}

function selectScripts(scripts, ignore) {
  const ignored = ignore.split(/\s+/).filter(Boolean).map(normalize);
  return scripts.filter(
    (script) => !ignored.some((path) => isWithin(script, path)),
  );
}

function normalize(path) {
  return path.replace(/^\.\//, "").replace(/\/+$/, "");
}

function isWithin(script, path) {
  return script === path || script.startsWith(`${path}/`);
}

function oversized(scripts, read) {
  return scripts.flatMap((script) => {
    const text = read(script);
    const lines = codeLines(text);
    if (isExempt(text) || lines <= LIMIT) return [];
    return [
      `${script}: file is ${lines} lines (limit ${LIMIT}); port it to Go or Python`,
    ];
  });
}

function codeLines(text) {
  return text.split("\n").filter((line) => !/^\s*(#|$)/.test(line)).length;
}

function isExempt(text) {
  return /^#\s*nolint:filelen/m.test(text);
}

export { codeLines, isExempt, main, oversized, selectScripts, UsageError };
