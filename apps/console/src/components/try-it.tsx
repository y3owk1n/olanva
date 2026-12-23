import { MousePointerClick } from "lucide-react";
import { useState } from "react";
import { openSite } from "@/components/site-rules";
import { SitePage } from "@/components/track-something";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useWorkspace } from "@/lib/workspace";

// B163: what the draft's rules would send on a page, without sending it.
export function TryIt() {
  const { path } = useWorkspace();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <MousePointerClick /> Try it on your site
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Try it on your site</DialogTitle>
          <DialogDescription>
            Use your site as a visitor would, and see what would be sent. Nothing really is.
          </DialogDescription>
        </DialogHeader>
        <SitePage
          action="Try it there"
          hint="Opens in a new tab. The link works once, for 10 minutes."
          onOpen={async (url) => (await openSite(path, { mode: "test", url })) && setOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
