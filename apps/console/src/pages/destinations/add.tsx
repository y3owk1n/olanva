import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { CopyButton } from "@/components/copy-button";
import { MakerBadge } from "@/components/maker-badge";
import { KindIcon, does } from "@/components/tool-icon";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { type Module, mayUse } from "@/lib/api";
import { useAsked } from "@/lib/asked";
import { CATEGORY, useCatalogue, useListed } from "@/lib/tools";
import { useMe, useWorkspace } from "@/lib/workspace";
import { DestinationForm } from "@/pages/destinations/form";

// A tool of the index that isn't installed, or of a plugin this workspace may not use yet.
type Wanted = {
  package: string;
  name: string;
  title: string;
  category: Module["category"];
  description: string;
  installed: boolean;
};

export function AddDestination() {
  const { ws } = useWorkspace();
  const all = useCatalogue();
  const catalogue = { data: all.data?.filter((m) => mayUse(m, ws.id)) };
  const listed = useListed().data?.filter((l) => l.kind === "destination");
  const wants: Wanted[] = [
    ...(all.data ?? [])
      .filter((m) => !mayUse(m, ws.id))
      .map((m) => ({
        package: m.plugin!.package,
        name: m.name,
        title: m.title,
        category: m.category,
        description: m.plugin!.description ?? does(m),
        installed: true,
      })),
    ...(listed ?? []).map((l) => ({ ...l, installed: false })),
  ];
  const [module, setModule] = useState<Module>();
  const [wanted, setWanted] = useState<Wanted>();
  const [open, setOpen] = useAsked("add");
  const [search, setSearch] = useState("");
  const webhook = catalogue.data?.find((m) => m.name === "webhook");
  // The tools page sends people here with the tool picked (B244).
  const [params, setParams] = useSearchParams();
  const add = params.get("add");
  const asked = catalogue.data?.find((m) => m.name === add);
  useEffect(() => {
    if (!asked) return;
    setModule(asked);
    setOpen(true);
    setParams({}, { replace: true });
  }, [asked, setOpen, setParams]);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setModule(undefined);
          setWanted(undefined);
          setSearch("");
        }
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <Plus /> Add destination
        </Button>
      </DialogTrigger>
      <DialogContent
        className={module ? "max-h-[90dvh] overflow-y-auto sm:max-w-xl" : "gap-0 overflow-hidden p-0 sm:max-w-lg"}
      >
        {module ? (
          <DestinationForm module={module} onDone={() => setOpen(false)} onBack={() => setModule(undefined)} />
        ) : wanted ? (
          <NotInstalled plugin={wanted} onBack={() => setWanted(undefined)} />
        ) : (
          <>
            <DialogHeader className="px-5 pt-5 pb-3">
              <DialogTitle>Add destination</DialogTitle>
              <DialogDescription>Pick a tool to send events to.</DialogDescription>
            </DialogHeader>
            <Command label="Search tools" className="rounded-none border-t bg-card">
              <CommandInput placeholder="Search tools" value={search} onValueChange={setSearch} />
              <CommandList className="max-h-[min(60dvh,28rem)]">
                {/* A tool that isn't listed still has a way in: its webhook, shaped in the field mapping. */}
                <CommandEmpty className="grid justify-items-center gap-3 px-6 py-8 text-center text-sm">
                  <p>
                    <span className="font-medium">{search.trim() || "That tool"} isn&apos;t listed yet.</span>
                    <span className="mt-1 block text-muted-foreground">
                      If it takes a webhook, send events there and shape each field to what it expects. Or ask whoever
                      runs Olanva to add it as a plugin.
                    </span>
                  </p>
                  <div className="flex flex-wrap justify-center gap-2">
                    {webhook && (
                      <Button size="sm" variant="outline" onClick={() => setModule(webhook)}>
                        Send by webhook
                      </Button>
                    )}
                    <CopyButton
                      value={`Could you add ${search.trim() || "this tool"} to Olanva as a plugin? We'd like to send our events to it. Tools are added at ${location.origin}/tools`}
                      label="Copy a request for a plugin"
                      text="Copy request"
                    />
                  </div>
                </CommandEmpty>
                {Object.entries(CATEGORY).map(([k, title]) => {
                  const ms = (catalogue.data ?? []).filter((m) => m.category === k);
                  return ms.length === 0 ? null : (
                    <CommandGroup key={k} heading={title}>
                      {ms.map((m) => (
                        <CommandItem
                          key={m.name}
                          value={`${m.title} ${title} ${m.name}`}
                          onSelect={() => setModule(m)}
                          className="gap-3 py-2"
                        >
                          <KindIcon module={m} className="ml-1 size-8" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{m.title}</span>
                            <span className="block truncate text-xs text-muted-foreground">{does(m)}</span>
                          </span>
                          {m.plugin && <MakerBadge plugin />}
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  );
                })}
                {wants.length > 0 && (
                  <CommandGroup heading="An admin adds these first">
                    {wants.map((l) => (
                      <CommandItem
                        key={`${l.package}:${l.name}`}
                        value={`${l.title} ${CATEGORY[l.category]} ${l.package}`}
                        onSelect={() => setWanted(l)}
                        className="py-2"
                      >
                        <span className="min-w-0 flex-1 px-1">
                          <span className="block truncate font-medium">{l.title}</span>
                          <span className="block truncate text-xs text-muted-foreground">{l.description}</span>
                        </span>
                        <MakerBadge plugin />
                      </CommandItem>
                    ))}
                  </CommandGroup>
                )}
              </CommandList>
            </Command>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// B239: a listed plugin that isn't installed. An admin goes on to review it, anyone else has
// a request to send one.
function NotInstalled({ plugin, onBack }: { plugin: Wanted; onBack: () => void }) {
  const { ws } = useWorkspace();
  const admin = useMe().data?.instanceAdmin ?? false;
  return (
    <div className="grid gap-4 p-5">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          {plugin.title} <MakerBadge plugin />
        </DialogTitle>
        <DialogDescription>{plugin.description}</DialogDescription>
      </DialogHeader>
      <p className="text-sm">
        {plugin.installed
          ? admin
            ? "It's installed, but not turned on for this workspace."
            : "An admin turns it on for this workspace first. Then you can set it up here."
          : `A third party made it. ${admin ? "See what it does, then install it." : "An admin adds it to Olanva first. Then it shows up here."}`}
      </p>
      <DialogFooter className="items-center">
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        {admin ? (
          <Button asChild>
            <Link to={`/tools?package=${encodeURIComponent(plugin.package)}`}>
              {plugin.installed ? "Turn it on" : "Review and install"}
            </Link>
          </Button>
        ) : (
          <CopyButton
            value={`Could you ${plugin.installed ? `turn on ${plugin.title} for ${ws.name}` : `add ${plugin.title} to Olanva`}? We'd like to send our events to it: ${location.origin}/tools?package=${encodeURIComponent(plugin.package)}`}
            label="Copy a request for an admin"
            text="Copy request"
          />
        )}
      </DialogFooter>
    </div>
  );
}
