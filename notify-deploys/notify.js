const ENVIRONMENTS = {
  production: "Production",
  staging: "Staging",
  uat: "UAT",
};
const SLACK_URL = /^https?:\/\/[^\s|<>]+$/;
const POST_TIMEOUT_MS = 30000;
const SECTION_LIMIT = 3000;
const TABLE_LIMIT = 10000;
const TABLE_ROWS = 100;
const PAIR = /^\s*([^:]*[^:\s])\s*:\s*(.*?)\s*$/;
const MARKDOWN_LINK = /\[([^\]]+)\]\(([^)]*)\)/g;

class InputError extends Error {}

class SlackError extends Error {}

function run(env, print) {
  return main(env, print).then(
    () => 0,
    (err) => {
      print(
        workflowCommand(
          "error",
          err.cause
            ? `${err.message}: ${err.cause.message || err.cause.code}`
            : err.message,
        ),
      );
      return 1;
    },
  );
}

async function main(env, print) {
  const input = (name) => env[`INPUT_${name.toUpperCase()}`] || "";
  const payload = message({
    application: input("application"),
    version: input("version"),
    previousVersion: input("previous-version"),
    environment: input("environment"),
    link: input("link"),
    details: input("details"),
    extraLinks: input("extra-links"),
    results: input("results"),
    actor: env.GITHUB_TRIGGERING_ACTOR || "",
    runUrl: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
    warn: (text) => print(workflowCommand("warning", text)),
  });
  await post(input("webhook-url"), payload);
}

function message({
  application,
  version,
  previousVersion,
  environment,
  link,
  details,
  extraLinks,
  results,
  actor,
  runUrl,
  warn,
}) {
  const resultList = results.split(/\s+/).filter(Boolean);
  if (!application || resultList.length === 0)
    throw new InputError("the application and results inputs are required");
  if (environment !== "" && !Object.hasOwn(ENVIRONMENTS, environment)) {
    throw new InputError(
      "the environment input must be production, staging, uat or empty",
    );
  }
  const environmentName = ENVIRONMENTS[environment] || "";
  const { status, emoji } = outcome(resultList);
  const shownLink = slackUrl({
    url: status === "Success" ? link : "",
    name: "link",
    warn,
  });
  const rows = [
    ["Outcome", `${emoji} ${status}`],
    ["Version", versionText(previousVersion, version)],
    ["Environment", environmentName],
    ["Triggered by", actor],
    ...pairs({ text: details, input: "details", format: "Label: value", warn }),
  ].filter(([, value]) => value !== "");
  const table = tableBlock(rows, warn);
  const links = linksText({
    shownLink,
    application,
    extraLinks,
    runUrl,
    warn,
  });
  return {
    text: escape(
      [
        environmentName && `[${environmentName}]`,
        `${status}:`,
        application,
        plainText(version),
      ]
        .filter(Boolean)
        .join(" "),
    ),
    unfurl_links: false,
    unfurl_media: false,
    blocks: [section(`*${escape(application)}*`), table, section(links)],
  };
}

function outcome(results) {
  if (results.includes("failure")) return { status: "Failed", emoji: "❌" };
  if (results.includes("cancelled"))
    return { status: "Cancelled", emoji: "⚠️" };
  if (results.every((result) => result === "success"))
    return { status: "Success", emoji: "✅" };
  return { status: "Skipped", emoji: "⏭️" };
}

function versionText(previousVersion, version) {
  if (!previousVersion || !version) return version;
  if (plainText(previousVersion) === plainText(version)) return version;
  return `${previousVersion} → ${version}`;
}

function plainText(value) {
  return value.replace(MARKDOWN_LINK, "$1");
}

function tableBlock(rows, warn) {
  if (rows.length > TABLE_ROWS)
    warn(
      `Dropped ${rows.length - TABLE_ROWS} rows to fit Slack's ${TABLE_ROWS}-row limit.`,
    );
  return {
    type: "table",
    column_settings: [{ is_wrapped: false }, { is_wrapped: true }],
    rows: fit({
      cells: rows
        .slice(0, TABLE_ROWS)
        .map(([label, value]) => [
          label,
          valueElements({ label, value, warn }),
        ]),
      warn,
    }).map(([label, elements]) => [
      richTextCell([{ type: "text", text: label, style: { bold: true } }]),
      richTextCell(elements),
    ]),
  };
}

function fit({ cells, warn }) {
  let room = TABLE_LIMIT;
  let isShortened = false;
  const fitted = cells
    .map(([label, elements]) => {
      room -= label.length;
      const kept = [];
      for (const element of elements) {
        if (element.text.length > room) isShortened = true;
        if (room <= 0) break;
        const text =
          element.text.length <= room
            ? element.text
            : element.text.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/, "") +
              "…";
        kept.push({ ...element, text });
        room -= element.text.length;
      }
      return [label, kept];
    })
    .filter(([, elements]) => elements.length > 0);
  if (isShortened)
    warn(
      `Shortened the table to fit Slack's ${TABLE_LIMIT.toLocaleString("en-US")}-character limit.`,
    );
  return fitted;
}

function valueElements({ label, value, warn }) {
  const elements = [];
  let plainStart = 0;
  for (const match of value.matchAll(MARKDOWN_LINK)) {
    const [markdown, text, url] = match;
    const shownUrl = slackUrl({
      url,
      name: `the ${label} link "${text}"`,
      warn,
    });
    elements.push({ type: "text", text: value.slice(plainStart, match.index) });
    elements.push(
      shownUrl ? { type: "link", url: shownUrl, text } : { type: "text", text },
    );
    plainStart = match.index + markdown.length;
  }
  elements.push({ type: "text", text: value.slice(plainStart) });
  return elements.filter((element) => element.text !== "");
}

function richTextCell(elements) {
  return {
    type: "rich_text",
    elements: [{ type: "rich_text_section", elements }],
  };
}

function linksText({ shownLink, application, extraLinks, runUrl, warn }) {
  const linksOf = (extras) =>
    [
      shownLink && `<${shownLink}|Open ${escape(application)}>`,
      ...extras,
      `<${runUrl}|View run>`,
    ]
      .filter(Boolean)
      .join(" · ");
  const extras = slackLinks(extraLinks, warn).map(
    ([text, url]) => `<${url}|${escape(text)}>`,
  );
  const keptExtras = extras.filter(
    (_, i) => linksOf(extras.slice(0, i + 1)).length <= SECTION_LIMIT,
  );
  if (keptExtras.length < extras.length) {
    warn(
      `Dropped ${extras.length - keptExtras.length} of extra-links to fit Slack's ${SECTION_LIMIT.toLocaleString("en-US")}-character limit.`,
    );
  }
  return linksOf(keptExtras);
}

function section(text) {
  return { type: "section", text: { type: "mrkdwn", verbatim: true, text } };
}

function slackLinks(text, warn) {
  return pairs({ text, input: "extra-links", format: "Text: URL", warn })
    .map(([linkText, url]) => [
      linkText,
      slackUrl({ url, name: `extra-links "${linkText}"`, warn }),
    ])
    .filter(([, url]) => url !== "");
}

function pairs({ text, input, format, warn }) {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .flatMap((line) => {
      const match = PAIR.exec(line);
      if (match) return [match.slice(1)];
      warn(`Dropped a line of ${input}: it must be "${format}".`);
      return [];
    });
}

function slackUrl({ url, name, warn }) {
  if (url === "" || SLACK_URL.test(url)) return url;
  warn(
    `Dropped ${name}: it must be an http(s) URL without whitespace, |, < or >.`,
  );
  return "";
}

function escape(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function post(webhookUrl, payload) {
  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(POST_TIMEOUT_MS),
  });
  if (!response.ok)
    throw new SlackError(
      `post to Slack failed with ${response.status}: ${await response.text()}`,
    );
}

function workflowCommand(name, text) {
  return `::${name}::${text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}`;
}

export { InputError, main, message, run, SlackError };
