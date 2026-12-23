import { useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { DirectoryRule, Role } from "@/lib/api";
import { ROLE } from "@/lib/roles";

// B310: everyone in one of the company's own groups, without adding them one by one.
export function DirectoryRules({
  company,
  rules,
  save,
  remove,
}: {
  company: string;
  rules: DirectoryRule[];
  save: (r: DirectoryRule) => Promise<boolean>;
  remove: (name: string) => void;
}) {
  const [role, setRole] = useState<Role>("viewer");
  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    if (await save({ name: String(new FormData(form).get("name")).trim(), role, approver: false })) form.reset();
  }
  const pick = (value: Role, label: string, onChange: (r: Role) => void) => (
    <Select value={value} onValueChange={(r) => onChange(r as Role)}>
      <SelectTrigger aria-label={label} className="w-36">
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
  );
  return (
    <section aria-labelledby="directory" className="mt-10">
      <h2 id="directory" className="text-lg font-semibold">
        From your company&apos;s directory
      </h2>
      <p className="mt-1 mb-4 max-w-[62ch] text-sm text-muted-foreground">
        Everyone in these groups at {company} is in here, from when they next sign in. Moved out of one there, they are
        out here too.
      </p>
      <div className="rounded-xl border bg-card">
        <ul aria-label="Directory groups" className="divide-y">
          {rules.map((r) => (
            <li key={r.name} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <span className="min-w-0 flex-1 basis-48 truncate font-medium">{r.name}</span>
              {pick(r.role, `Role of ${r.name}`, (to) => void save({ ...r, role: to }))}
              <Button variant="ghost" size="icon" aria-label={`Remove ${r.name}`} onClick={() => remove(r.name)}>
                <X />
              </Button>
            </li>
          ))}
        </ul>
        <form
          onSubmit={add}
          className={`flex flex-wrap items-center gap-3 px-5 py-4 ${rules.length ? "border-t" : ""}`}
        >
          <Input
            name="name"
            aria-label="Group in your directory"
            placeholder="A group's name or id, as it is there"
            required
            maxLength={300}
            className="min-w-0 flex-1 basis-56"
          />
          {pick(role, "Role for them", setRole)}
          <Button type="submit" variant="outline">
            Add
          </Button>
        </form>
      </div>
    </section>
  );
}
