import { CopyButton } from "@/components/copy-button";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";

// A new account's password, in the dialog that made it.
export function OneTime({
  title,
  email,
  password,
  note,
}: {
  title?: string;
  email: string;
  password: string;
  note?: string | undefined;
}) {
  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{title ?? `${email} can sign in`}</DialogTitle>
        {note && <DialogDescription>{note}</DialogDescription>}
      </DialogHeader>
      <Field>
        <FieldLabel>One-time password</FieldLabel>
        <InputGroup>
          <InputGroupInput
            readOnly
            value={password}
            aria-label="One-time password"
            onFocus={(e) => e.currentTarget.select()}
            className="font-mono text-xs"
          />
          <InputGroupAddon align="inline-end">
            <CopyButton value={password} label="Copy the password" />
          </InputGroupAddon>
        </InputGroup>
        <FieldDescription>
          Shown this once. Send it to them privately. They change it under Change password after signing in.
        </FieldDescription>
      </Field>
    </div>
  );
}
