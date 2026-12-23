import { KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { CopyButton } from "@/components/copy-button";
import { SendToEngineer } from "@/components/send-to-engineer";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import type { Source } from "@/lib/api";
import { ago, count } from "@/lib/format";
import { can, useWorkspace } from "@/lib/workspace";
import { Panel } from "@/pages/sources/panel";

// A server's keys for the developer. The secret comes only once, right after it is made.
export function ServerSetup({ source }: { source: Source }) {
  const { ws } = useWorkspace();
  const location = useLocation();
  const navigate = useNavigate();
  // Kept in memory and taken out of history, so a reload or Back can't show it again.
  const [secret] = useState(() => (location.state as { secret?: string } | null)?.secret);
  useEffect(() => {
    if (location.state) void navigate(".", { replace: true, state: null });
  }, [location.state, navigate]);
  return (
    <>
      {secret && (
        <Alert className="border-caution/40 bg-caution-soft">
          <KeyRound />
          <AlertTitle>Copy the secret now</AlertTitle>
          <AlertDescription>
            <p>It&apos;s shown this once. Your developer keeps it in the server&apos;s settings, never in a page.</p>
            <InputGroup className="mt-2 max-w-md">
              <InputGroupInput
                readOnly
                value={secret}
                aria-label="Secret"
                className="font-mono text-xs"
                onFocus={(e) => e.currentTarget.select()}
              />
              <InputGroupAddon align="inline-end">
                <CopyButton value={secret} label="Copy the secret" />
              </InputGroupAddon>
            </InputGroup>
          </AlertDescription>
        </Alert>
      )}
      <Panel
        id="keys"
        title="For your developer"
        lede="Your server sends events with this key. The install page has the code."
        action={can(ws, "edit") && <SendToEngineer />}
      >
        <Field>
          <FieldLabel htmlFor="write-key">Write key</FieldLabel>
          <InputGroup className="max-w-md">
            <InputGroupInput
              id="write-key"
              readOnly
              value={source.writeKey}
              className="font-mono text-xs"
              onFocus={(e) => e.currentTarget.select()}
            />
            <InputGroupAddon align="inline-end">
              <CopyButton value={source.writeKey} label="Copy the write key" />
            </InputGroupAddon>
          </InputGroup>
          <FieldDescription>
            {source.auth === "secret"
              ? "Each request also carries the secret, shown once when this source was added."
              : "This source takes events with the key alone."}
          </FieldDescription>
        </Field>
      </Panel>
      <Panel id="arrived" title="What arrived">
        <p className="text-sm">
          {source.lastEventAt
            ? `Last event ${ago(source.lastEventAt)}, ${count(source.lastDay)} in the last day.`
            : source.everSent
              ? "Quiet for over a week."
              : "Nothing yet. Events show here once your server sends its first one."}
        </p>
      </Panel>
    </>
  );
}
