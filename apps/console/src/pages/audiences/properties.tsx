import { Plus, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Confirm } from "@/components/confirm";
import { EventPicker } from "@/components/event-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import type { Config } from "@/lib/api";
import { showError } from "@/lib/workspace";
import { TabBar } from "@/pages/audiences/tab-bar";

// D25: the properties an event is counted by, so a rule can filter by them.
export function Properties({
  config,
  edit,
  change,
}: {
  config: Config;
  edit: boolean;
  change: (fn: (c: Config) => void) => void;
}) {
  const rollups = Object.entries(config.rollups ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const [open, setOpen] = useState(false);
  const [event, setEvent] = useState("");
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const props = String(new FormData(e.currentTarget).get("props") ?? "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    if (!event) return showError(new Error("Choose an event"));
    if (!props.length) return;
    change((c) => {
      c.rollups = { ...(c.rollups ?? {}), [event]: props.slice(0, 3) };
    });
    setEvent("");
    setOpen(false);
  }
  const add = edit && (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Plus /> Add properties
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-6">
          <DialogHeader>
            <DialogTitle>Add filter properties</DialogTitle>
            <DialogDescription>Audience rules can then filter this event by them.</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel>Event</FieldLabel>
              <EventPicker label="Event" value={event} onChange={setEvent} className="w-full" />
            </Field>
            <Field>
              <FieldLabel htmlFor="rollup-props">Properties</FieldLabel>
              <Input id="rollup-props" name="props" required placeholder="category, brand" />
              <FieldDescription>Up to three, separated by commas.</FieldDescription>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="submit">Add to draft</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
  return (
    <>
      <TabBar
        note="Event properties audience rules can filter by, such as an order's category. Counted from when published."
        action={rollups.length > 0 && add}
      />
      {rollups.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No filter properties yet</EmptyTitle>
            <EmptyDescription>Add one to build audiences like "bought a plant".</EmptyDescription>
          </EmptyHeader>
          {add && <EmptyContent>{add}</EmptyContent>}
        </Empty>
      ) : (
        <ItemGroup aria-label="Filter properties" className="rounded-xl border bg-card">
          {rollups.map(([event, props], i) => (
            <div role="listitem" key={event}>
              {i > 0 && <ItemSeparator />}
              <Item className="rounded-none">
                <ItemContent>
                  <ItemTitle className="text-base">{event}</ItemTitle>
                  <ItemDescription>Filter by {props.join(", ")}</ItemDescription>
                </ItemContent>
                {edit && (
                  <ItemActions>
                    <Confirm
                      title={`Stop filtering ${event}?`}
                      description="Audiences that filter by these properties stop matching."
                      action="Remove"
                      onConfirm={() => change((c) => void delete c.rollups![event])}
                    >
                      <Button variant="ghost" size="icon" aria-label={`Stop counting ${event} by its properties`}>
                        <Trash2 />
                      </Button>
                    </Confirm>
                  </ItemActions>
                )}
              </Item>
            </div>
          ))}
        </ItemGroup>
      )}
    </>
  );
}
