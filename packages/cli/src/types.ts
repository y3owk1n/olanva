// B62: TypeScript for the published tracking plan, which types track in both SDKs.

type Schema = {
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: Schema;
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
};
type PlanEntry = { properties?: Schema };

const SCALAR: Record<string, string> = {
  string: "string",
  number: "number",
  integer: "number",
  boolean: "boolean",
  null: "null",
};

function typeOf(s: Schema | undefined, indent: string): string {
  if (!s) return "unknown";
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(" | ");
  if (s.anyOf) return s.anyOf.map((x) => typeOf(x, indent)).join(" | ");
  const types = [s.type ?? []].flat();
  if (types.length === 0) return s.properties ? objectOf(s, indent) : "unknown";
  return types
    .map((t) =>
      t === "object"
        ? objectOf(s, indent)
        : t === "array"
          ? `Array<${typeOf(s.items, indent)}>`
          : (SCALAR[t] ?? "unknown"),
    )
    .join(" | ");
}

// Properties not listed are allowed unless the schema says otherwise.
function objectOf(s: Schema, indent: string): string {
  const inner = `${indent}  `;
  const required = new Set(s.required ?? []);
  const lines = Object.entries(s.properties ?? {}).map(
    ([k, v]) => `${inner}${JSON.stringify(k)}${required.has(k) ? "" : "?"}: ${typeOf(v, inner)};`,
  );
  if (s.additionalProperties !== false) lines.push(`${inner}[key: string]: unknown;`);
  return `{\n${lines.join("\n")}\n${indent}}`;
}

export function planTypes(plan: Record<string, PlanEntry>, version: number): string {
  const events = Object.entries(plan)
    .filter(([name]) => name !== "*")
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(
      ([name, e]) =>
        `    ${JSON.stringify(name)}: ${e.properties ? typeOf(e.properties, "    ") : "Record<string, unknown>"};`,
    );
  return `// Made by \`olanva types\` from published version ${version}. Run it again after a publish rather than editing.
export {};
declare global {
  interface OlanvaTrackingPlan {
${events.join("\n")}
  }
}
`;
}
