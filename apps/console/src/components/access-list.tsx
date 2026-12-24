import { useState, type FormEvent } from "react";
import { CalendarClock } from "lucide-react";
import { Confirm } from "@/components/confirm";
import { OneTime } from "@/components/one-time";
import { TextField } from "@/components/text-field";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { call, type MemberRow, type Role } from "@/lib/api";
import { useAsked } from "@/lib/asked";
import { ROLE, ROLE_MAY } from "@/lib/roles";
import { showError, useMe } from "@/lib/workspace";

// The people of a workspace or of a group of them (B306, B308).

export type Given = { email: string; role: Role; approver: boolean; until: string | null };
type Save = (g: Given) => Promise<boolean>;
const approves = (role: Role) => role === "owner" || role === "marketer";

// A day where they are, and the last moment of it, which is when the access ends.
const today = () => new Date().toLocaleDateString("en-CA");
const dayOf = (until: string | null) => (until ? new Date(until).toLocaleDateString("en-CA") : "");
const endOf = (day: string) => (day ? new Date(`${day}T23:59:59`).toISOString() : null);
const shown = (until: string) =>
  new Date(until).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" });

export function AccessList({
  people,
  edit,
  place,
  save,
  remove,
}: {
  people: MemberRow[];
  edit: boolean;
  place: string;
  save: Save;
  remove: (m: MemberRow) => void;
}) {
  return (
    <ItemGroup aria-label="People" className="rounded-xl border bg-card">
      {people.map((m, i) => {
        const given = { email: m.email, role: m.role, approver: m.approver, until: m.until };
        // A group's owner is one in all of it, so only the group can change that.
        const fixed = !edit || (!!m.group && m.role === "owner");
        return (
          <div role="listitem" key={m.userId}>
            {i > 0 && <ItemSeparator />}
            <Item className="rounded-none">
              <ItemMedia>
                <Avatar className="size-9">
                  <AvatarFallback className="bg-secondary text-xs font-medium">
                    {(m.name || m.email).slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
              </ItemMedia>
              <ItemContent className="min-w-0 basis-40">
                <ItemTitle>{m.name}</ItemTitle>
                <ItemDescription className="truncate">
                  {m.email}
                  {m.group && `, through ${m.group}${m.directory ? ", by the directory" : ""}`}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="flex-wrap gap-3">
                <Ends m={m} disabled={fixed} onChange={(until) => void save({ ...given, until })} />
                <Select value={m.role} disabled={fixed} onValueChange={(r) => void save({ ...given, role: r as Role })}>
                  <SelectTrigger size="sm" className="w-36" aria-label={`Role of ${m.email}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(ROLE) as Role[]).map((r) => (
                      <SelectItem key={r} value={r}>
                        {ROLE[r]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={m.approver}
                    disabled={fixed || !approves(m.role)}
                    onCheckedChange={(on) => void save({ ...given, approver: on === true })}
                  />
                  Approver
                </label>
                {edit && !m.group && (
                  <Confirm title={`Remove ${m.email} from ${place}?`} action="Remove" onConfirm={() => remove(m)}>
                    <Button variant="ghost" size="sm">
                      Remove
                    </Button>
                  </Confirm>
                )}
              </ItemActions>
            </Item>
          </div>
        );
      })}
    </ItemGroup>
  );
}

// Said only when there is an end, and else a quiet button to set one.
function Ends({
  m,
  disabled,
  onChange,
}: {
  m: MemberRow;
  disabled: boolean;
  onChange: (until: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  if (disabled) return m.until ? <span className="text-sm text-muted-foreground">Until {shown(m.until)}</span> : null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={m.until ? "" : "text-muted-foreground"}
          aria-label={`${m.until ? `Until ${shown(m.until)}` : "No end"}, when access ends for ${m.email}`}
        >
          <CalendarClock /> {m.until ? `Until ${shown(m.until)}` : "No end"}
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="When access ends" align="end" className="w-64">
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            onChange(endOf(String(new FormData(e.currentTarget).get("until"))));
            setOpen(false);
          }}
        >
          <TextField label="Last day" name="until" type="date" min={today()} defaultValue={dayOf(m.until)} required />
          <div className="flex justify-between gap-2">
            {m.until ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => (onChange(null), setOpen(false))}>
                No end
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit" size="sm">
              Save
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export function AddPerson({ place, note, save }: { place: string; note?: string; save: Save }) {
  const admin = useMe().data?.instanceAdmin ?? false;
  const [open, setOpen] = useAsked("add");
  const [role, setRole] = useState<Role>("marketer");
  const [made, setMade] = useState<{ email: string; password: string; added: boolean }>();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const email = String(f.get("email")).trim();
    const name = String(f.get("name") ?? "").trim();
    // An instance admin makes the account first when there is none. Its password is shown once.
    let password: string | undefined;
    if (admin && name !== "") {
      try {
        password = (await call<{ password: string }>("POST", "/users", { email, name })).password;
      } catch (err) {
        return showError(err);
      }
    }
    const added = await save({
      email,
      role,
      approver: f.get("approver") === "on",
      until: endOf(String(f.get("until") ?? "")),
    });
    // The account exists now, so its password is shown even when adding it here failed.
    if (password) setMade({ email, password, added });
    else if (added) setOpen(false);
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setMade(undefined);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">Add person</Button>
      </DialogTrigger>
      <DialogContent>
        {made ? (
          <OneTime
            title={made.added ? `${made.email} can sign in` : `${made.email} has an account but is not in ${place}`}
            email={made.email}
            password={made.password}
            note={made.added ? undefined : "Add them again with the name left empty."}
          />
        ) : (
          <form onSubmit={submit} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Add a person</DialogTitle>
              <DialogDescription>
                {note && `${note} `}
                {admin
                  ? "Give a name to make a new account. Leave it empty to add someone who already has one."
                  : "They need an Olanva account first. An instance admin makes accounts."}
              </DialogDescription>
            </DialogHeader>
            <TextField label="Email" name="email" type="email" required />
            {admin && <TextField label="Name for a new account" name="name" maxLength={100} />}
            <Field>
              <FieldLabel htmlFor="member-role">Role</FieldLabel>
              <Select value={role} onValueChange={(r) => setRole(r as Role)}>
                <SelectTrigger id="member-role" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(ROLE) as Role[]).map((r) => (
                    <SelectItem key={r} value={r}>
                      {ROLE[r]}: {ROLE_MAY[r].replace(/^./, (c) => c.toLowerCase())}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <TextField
              label="Last day, if it ends"
              name="until"
              type="date"
              min={today()}
              hint="For a contractor or an agency. Leave it empty for someone who stays."
            />
            {approves(role) && (
              <Field orientation="horizontal">
                <Checkbox id="member-approver" name="approver" />
                <FieldLabel htmlFor="member-approver" className="font-normal">
                  Can approve other people&apos;s changes
                </FieldLabel>
              </Field>
            )}
            <DialogFooter>
              <Button type="submit">Add person</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
