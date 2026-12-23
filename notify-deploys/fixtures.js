import { message } from "./notify.js";

const RUN_URL = "https://github.com/example/repo/actions/runs/1";

const text = (value) => ({ type: "text", text: value });
const link = (url, value) => ({ type: "link", url, text: value });
const row = (label, ...values) => [
  cell({ type: "text", text: label, style: { bold: true } }),
  cell(...values),
];
const cell = (...elements) => ({
  type: "rich_text",
  elements: [{ type: "rich_text_section", elements }],
});
const ROWS = [
  row("Outcome", text("✅ Success")),
  row("Version", text("v1.2.3")),
  row("Environment", text("Staging")),
  row("Triggered by", text("octocat")),
];

function build(overrides = {}) {
  const warnings = [];
  const payload = message({
    application: "Backend",
    version: "v1.2.3",
    previousVersion: "",
    environment: "staging",
    link: "",
    details: "",
    extraLinks: "",
    results: "success success",
    actor: "octocat",
    runUrl: RUN_URL,
    warn: (warning) => warnings.push(warning),
    ...overrides,
  });
  const [header, table, links] = payload.blocks;
  return {
    payload,
    header: header.text.text,
    table,
    links: links.text.text,
    warnings,
  };
}

export { build, link, row, ROWS, RUN_URL, text };
