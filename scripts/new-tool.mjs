// Starts a built-in tool: `pnpm new-tool acme "Acme"`. It makes integrations/acme, which already builds and passes
// the plugin check, and lists it in the catalogue. docs/plugins.md says what goes in it.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const [name, title] = process.argv.slice(2);
if (!/^[a-z][a-z0-9-]{1,39}$/.test(name ?? "") || !title) {
  console.error('Say its name and title, such as: pnpm new-tool acme "Acme"');
  process.exit(1);
}
const root = join(import.meta.dirname, "..");
const dir = join(root, "integrations", name);
await mkdir(dir);
await mkdir(join(dir, "src"));
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const write = (path, value) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`);

// The rest is as another tool's is, so there is one shape to change.
const like = join(root, "integrations/callrail");
for (const f of ["tsconfig.json", "tsconfig.build.json"]) await copyFile(join(like, f), join(dir, f));
await write(join(dir, "package.json"), {
  ...(await json(join(like, "package.json"))),
  name: `@olanva/${name}`,
  description: `${title}.`,
  olanva: {
    kit: (await json(join(like, "package.json"))).olanva.kit,
    modules: [{ kind: "source", name, title, hosts: [], purposes: [] }],
  },
});
await writeFile(
  join(dir, "src/index.ts"),
  `import { z } from "zod";
import { defineSource, eventSetting, type Plugin } from "@olanva/plugin-kit";

// What ${title} sends, from its docs (say which page, and when you read it). Not verified against a live account.
const ${name.replace(/-(.)/g, (_, c) => c.toUpperCase())} = defineSource({
  name: "${name}",
  title: "${title}",
  kind: "webhook",
  about: "What it brings, in a few words",
  settings: z.object({ event: eventSetting("Lead Created") }),
  secrets: ["signingSecret"],
  guide: ["Where in ${title} each setting comes from"],
  // Why a request isn't ${title}'s, or undefined when it is.
  verify: () => "unsigned",
  hook: () => ({ ignored: "nothing is read from it yet" }),
});

export const olanva: Plugin = { sources: [${name.replace(/-(.)/g, (_, c) => c.toUpperCase())}] };
`,
);
await writeFile(
  join(dir, "README.md"),
  `# ${title}

What it is for, and what is particular about it.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by \`pnpm readmes\`. Change the code, not this. -->
`,
);
const list = join(root, "packages/catalogue/package.json");
const catalogue = await json(list);
catalogue.dependencies = Object.fromEntries(
  Object.entries({ ...catalogue.dependencies, [`@olanva/${name}`]: "workspace:*" }).sort(([a], [b]) =>
    a < b ? -1 : 1,
  ),
);
await write(list, catalogue);
spawnSync("pnpm", ["install"], { cwd: root, stdio: "inherit" });
console.log(`Made integrations/${name}. Write what it does, then: pnpm build && pnpm readmes`);
