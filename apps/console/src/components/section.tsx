import { CopyButton } from "@/components/copy-button";
import { FieldDescription, FieldLabel, Field as UiField } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";

export function Section({
  id,
  title,
  lede,
  action,
  children,
}: {
  id: string;
  title: string;
  lede?: string | undefined;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id}>
      {/* The tab already names the section on screen. */}
      <h2 id={id} className="sr-only">
        {title}
      </h2>
      {(lede || action) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          {lede ? <p className="max-w-[62ch] text-sm text-muted-foreground">{lede}</p> : <span />}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Shown({ title, value, note }: { title: string; value: string; note: string }) {
  return (
    <UiField>
      <FieldLabel>{title}</FieldLabel>
      <InputGroup>
        <InputGroupInput
          readOnly
          value={value}
          aria-label={title}
          onFocus={(e) => e.currentTarget.select()}
          className="font-mono text-xs"
        />
        <InputGroupAddon align="inline-end">
          <CopyButton value={value} label={`Copy the ${title.toLowerCase()}`} />
        </InputGroupAddon>
      </InputGroup>
      <FieldDescription>{note}</FieldDescription>
    </UiField>
  );
}
