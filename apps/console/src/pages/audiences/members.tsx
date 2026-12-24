import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import { Face } from "@/components/face";
import { ShowMore } from "@/components/show-more";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemSeparator, ItemTitle } from "@/components/ui/item";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { type AudienceMembers, get } from "@/lib/api";
import { ago, count } from "@/lib/format";
import { Failed, useWorkspace } from "@/lib/workspace";
import { lost } from "@/lib/missing";

// B222: who is in an audience now, newest joiners first, each opening their profile.
export function Members({ audience, name, children }: { audience: string; name: string; children: ReactNode }) {
  const { path } = useWorkspace();
  const [open, setOpen] = useState(false);
  const q = useInfiniteQuery({
    queryKey: ["audience-members", path, audience],
    queryFn: ({ pageParam }) =>
      get<AudienceMembers>(
        `${path}/audiences/${audience}/members${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ""}`,
      ),
    initialPageParam: "",
    getNextPageParam: (last) => last.next,
    enabled: open,
  });
  const first = q.data?.pages[0];
  const members = q.data?.pages.flatMap((p) => p.members) ?? [];
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>{children}</SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{name}</SheetTitle>
          <SheetDescription>
            {first
              ? `${count(first.total)} ${first.total === 1 ? "person" : "people"} in it now, newest first.`
              : "Who is in it now."}
          </SheetDescription>
        </SheetHeader>
        {lost(q) ? (
          <Failed error={q.error} retry={() => q.refetch()} />
        ) : !q.data ? (
          <div className="grid place-items-center py-10">
            <Spinner />
          </div>
        ) : members.length === 0 ? (
          <p className="px-4 text-sm text-muted-foreground">No one is in it right now.</p>
        ) : (
          <ItemGroup aria-label={`Members of ${name}`} className="mx-4 mb-4 rounded-xl border bg-card">
            {members.map((m, i) => {
              const who = m.name ?? m.email ?? m.phone ?? m.userId ?? "Anonymous visitor";
              return (
                <div role="listitem" key={m.id}>
                  {i > 0 && <ItemSeparator />}
                  <Item asChild size="sm" className="flex-nowrap rounded-none">
                    <Link to={`../profiles/${m.id}`} relative="path">
                      <Face name={who} className="size-8 text-xs" />
                      <ItemContent className="min-w-0 gap-0">
                        <ItemTitle className="block w-full truncate">{who}</ItemTitle>
                        <ItemDescription className="truncate">
                          {m.name && m.email ? m.email : `Joined ${ago(m.joinedAt)}`}
                        </ItemDescription>
                      </ItemContent>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                    </Link>
                  </Item>
                </div>
              );
            })}
          </ItemGroup>
        )}
        <ShowMore q={q} what="members" />
      </SheetContent>
    </Sheet>
  );
}
