import { type FormEvent, useState } from "react";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

export function NameGroup({
  title,
  action,
  name,
  save,
  children,
}: {
  title: string;
  action: string;
  name?: string;
  save: (name: string) => Promise<boolean>;
  children: React.ReactElement;
}) {
  const [open, setOpen] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (await save(String(new FormData(e.currentTarget).get("name")).trim())) setOpen(false);
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <TextField
            label="Name"
            name="name"
            defaultValue={name}
            placeholder="A brand, a region or a client"
            required
            maxLength={100}
            autoFocus
          />
          <DialogFooter>
            <Button type="submit">{action}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
