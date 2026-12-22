import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";

// A dialog a link can open, by ?do=<what>. The word goes once it has, so a reload or Back doesn't
// open it again.
export function useAsked(what: string): [open: boolean, setOpen: (o: boolean) => void] {
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(false);
  const asked = params.get("do") === what;
  useEffect(() => {
    if (!asked) return;
    setOpen(true);
    setParams(
      (p) => {
        p.delete("do");
        return p;
      },
      { replace: true },
    );
  }, [asked, setParams]);
  return [open, setOpen];
}
