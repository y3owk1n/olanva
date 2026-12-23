import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { call } from "@/lib/api";
import { showError, useWorkspace } from "@/lib/workspace";
import { Section, Shown } from "@/components/section";

const ASK = [
  "Which campaign paid off best last month?",
  "Where do people from Singapore land, and do they buy?",
  "Why did sales dip last week?",
];

// B326: a key an AI assistant reads the reports with.
export function AskAssistant() {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const [key, setKey] = useState<string>();
  const at = `${location.origin}/mcp`;
  async function connect() {
    try {
      setKey((await call<{ key: string }>("POST", `${path}/keys`, { name: "AI assistant", reports: true })).key);
      await qc.invalidateQueries({ queryKey: ["keys", path] });
    } catch (err) {
      showError(err);
    }
  }
  const command = `claude mcp add --transport http olanva ${at} --header "Authorization: Bearer ${key}"`;
  return (
    <Section id="assistant" title="AI assistant">
      <div className="max-w-2xl rounded-xl border bg-card p-5 md:p-6">
        <p className="text-lg font-semibold">Ask about your numbers in your own words</p>
        <p className="mt-1.5 text-muted-foreground">
          Connect Claude or another AI assistant to {ws.name}. It can read the reports. It can&apos;t change anything,
          or see who your customers are.
        </p>
        <ul className="mt-4 grid gap-1.5">
          {ASK.map((q) => (
            <li key={q} className="text-sm">
              &ldquo;{q}&rdquo;
            </li>
          ))}
        </ul>
        {!key ? (
          <Button className="mt-5" onClick={() => void connect()}>
            <Sparkles /> Connect an assistant
          </Button>
        ) : (
          <div className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-6 border-t pt-5">
            <div>
              <div className="mb-2 flex items-center justify-between gap-3">
                <p className="text-sm font-medium">In Claude Code, run this once</p>
                <CopyButton value={command} label="Copy the command" text="Copy" />
              </div>
              <pre
                aria-label="Command"
                className="rounded-lg bg-muted/60 px-3 py-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap"
              >
                {command}
              </pre>
            </div>
            <div className="grid gap-4">
              <p className="text-sm text-muted-foreground">
                In another assistant, add an MCP server with this address, and send the key as an Authorization header.
              </p>
              <Shown title="Address" value={at} note="Your Olanva must be reachable from where the assistant runs." />
              <Shown title="Authorization" value={`Bearer ${key}`} note="Shown this once. Revoke it under API keys." />
            </div>
          </div>
        )}
      </div>
    </Section>
  );
}
