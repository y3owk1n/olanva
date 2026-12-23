// Writes each integration's README from what its code declares, so it says what the code does. The words
// between the title and the mark are written by hand and kept. `node scripts/readmes.mjs`, or with
// --check to say which are out of date. Build first, as it reads what was built.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "../packages/sources/node_modules/zod/index.js";

const root = join(import.meta.dirname, "../integrations");
const MARK = "<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->";
const list = (xs) => new Intl.ListFormat("en").format(xs);
const cell = (s) =>
  String(s ?? "")
    .replaceAll("|", "\\|")
    .replaceAll("\n", " ");
const DAY = 86_400_000;
const age = (ms) => (ms >= 730 * DAY ? `${Math.round(ms / DAY / 365)} years` : `${Math.round(ms / DAY)} days`);
// Each a sentence, so they read on from one another.
const sentence = (s) => (typeof s === "string" && s && !/[.!?]$/.test(s.trim()) ? `${s.trim()}.` : s);
const HASHED = {
  email: "email",
  email_google: "email",
  email_google_dm: "email",
  email_bare: "email",
  phone: "phone",
  phone_digits: "phone",
  name: "name",
  name_plain: "name",
  name_bare: "name",
  city: "city",
  state: "state",
  zip: "postcode",
  country: "country",
  id: "your own id for them",
};
const TEST = {
  test_event_code: "with a test code from the tool",
  validation_endpoint: "checked by the tool and not counted",
  validate_only: "checked by the tool and not counted",
  marked: "sent as a test event",
};
const CATEGORY = {
  ads: "Ad platform",
  analytics: "Analytics",
  messaging: "Messaging",
  warehouse: "Warehouse",
  other: "Other",
};
const COMES = {
  webhook: "Sends its records as they happen, to an address Olanva gives you.",
  pull: "Read every five minutes, for what changed.",
  costs: "What each campaign cost each day, read every hour.",
  page: "Runs on your website with the Olanva tag. Nothing is added to your pages by hand.",
};

function settings(m) {
  const { properties = {}, required = [] } = z.toJSONSchema(m.settings, { io: "input", unrepresentable: "any" });
  const words = (k) =>
    k
      .replace(/([A-Z])/g, " $1")
      .toLowerCase()
      .replace(/^./, (c) => c.toUpperCase())
      .replace(/^Api\b/, "API");
  const rows = [...new Set([...m.secrets, ...Object.keys(properties)])].map((k) => {
    const p = properties[k] ?? {};
    const note = [
      m.secrets.includes(k) && "Secret, kept encrypted.",
      sentence(p.description),
      typeof p.default === "string" && p.default && `\`${p.default.split("\n").join(", ")}\` unless changed.`,
      !required.includes(k) &&
        !m.secrets.includes(k) &&
        p.default === undefined &&
        !/optional/i.test(p.description ?? "") &&
        "Optional.",
    ]
      .filter(Boolean)
      .join(" ");
    return `| ${cell(p.title ?? words(k))} | ${cell(note)} |`;
  });
  return rows.length ? ["", "| Setting | |", "| --- | --- |", ...rows] : [];
}
const guide = (m) =>
  m.guide?.length ? ["", "**Setting it up**", "", ...m.guide.map((g, i) => `${i + 1}. ${sentence(g)}`)] : [];

function destination(m, spec) {
  const hashed = [...new Set((m.hashed ?? []).map((h) => HASHED[h.kind]))];
  const facts = [
    m.category !== "other" && `**What it is:** ${CATEGORY[m.category]}${m.audience ? ", which takes audiences" : ""}.`,
    `**Sends to:** ${list([...spec.hosts.map((h) => `\`${h}\``), ...(spec.hostSettings || !spec.hosts.length ? ["the address you give it"] : [])])}.`,
    `**Only about people who allow:** ${spec.purposes.length ? list(spec.purposes) : "whatever you pick when you add it"}.`,
    hashed.length && `**Hashed before it leaves:** ${list(hashed)}.`,
    m.match?.clickIds.length && `**Ad clicks it is matched by:** ${list(m.match.clickIds.map((c) => `\`${c}\``))}.`,
    m.browser &&
      `**On your pages:** it can run there too, ${m.pairs ? "but only a purchase can come from both, as it has no way to tell two copies of anything else apart" : "under the same event id, so nothing counts twice"}.`,
    !m.warehouse &&
      !m.audience &&
      Number.isFinite(m.maxEventAgeMs) &&
      `**Oldest event it takes:** ${age(m.maxEventAgeMs)}.`,
    m.testMode && `**Tests:** ${TEST[m.testMode]}.`,
    m.erase && `**Erasing a person:** Olanva asks it to delete them too.`,
  ].filter(Boolean);
  const names = Object.entries(m.purchase?.names ?? {});
  return [
    `## ${m.title}`,
    "",
    ...facts.map((f) => `- ${f}`),
    ...(names.length
      ? [
          "",
          "| What happens | What it hears |",
          "| --- | --- |",
          ...names.map(([a, b]) => `| ${cell(a)} | \`${cell(b)}\` |`),
        ]
      : []),
    ...settings(m),
    ...guide(m),
  ];
}
function source(m, spec) {
  const to = m.kind === "costs" || m.kind === "pull" ? spec.hosts : [];
  return [
    `## ${m.title}${m.kind === "costs" || m.kind === "page" || /forms|business/i.test(m.title) ? "" : ", bringing in"}`,
    "",
    ...(m.about ? [`${m.about}.`, ""] : []),
    `- **How:** ${COMES[m.kind]}`,
    ...(to.length ? [`- **Reads from:** ${list(to.map((h) => `\`${h}\``))}.`] : []),
    ...settings(m),
    ...guide(m),
  ];
}

async function readme(dir) {
  const pj = JSON.parse(await readFile(join(root, dir, "package.json"), "utf8"));
  const { olanva } = await import(pathToFileURL(join(root, dir, "dist/index.js")).href);
  const had = await readFile(join(root, dir, "README.md"), "utf8").catch(() => "");
  const by = had.includes(MARK)
    ? had.slice(0, had.indexOf(MARK)).trimEnd()
    : `# ${pj.olanva.modules[0].title}\n\n${pj.description}`;
  const parts = pj.olanva.modules.flatMap((spec) => {
    const m = (spec.kind === "destination" ? olanva.destinations : olanva.sources).find((x) => x.name === spec.name);
    return ["", ...(spec.kind === "destination" ? destination(m, spec) : source(m, spec))];
  });
  const files = (await readdir(join(root, dir, "src"), { withFileTypes: true })).map(
    (f) => `\`${f.name}${f.isDirectory() ? "/" : ""}\``,
  );
  const end = [
    "",
    "## Its code",
    "",
    `In [\`src\`](src): ${list(files.sort())}. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.`,
  ];
  return { had, now: `${[by, "", MARK, ...parts, ...end].join("\n")}\n` };
}

const check = process.argv.includes("--check");
const stale = [];
for (const dir of (await readdir(root)).sort()) {
  const { had, now } = await readme(dir);
  if (had === now) continue;
  stale.push(dir);
  if (!check) await writeFile(join(root, dir, "README.md"), now);
}
if (stale.length) process.stdout.write(`${check ? "Out of date, run pnpm readmes" : "Written"}: ${stale.join(", ")}\n`);
if (check && stale.length) process.exit(1);
