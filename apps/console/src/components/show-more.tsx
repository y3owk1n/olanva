import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

// B225: the next page of a list, under it. Nothing shows once the list is complete.
export function ShowMore({
  q,
  what,
}: {
  q: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown };
  what: string;
}) {
  if (!q.hasNextPage) return null;
  return (
    <div className="flex justify-center p-3">
      <Button variant="ghost" size="sm" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
        {q.isFetchingNextPage && <Spinner />}
        Show older {what}
      </Button>
    </div>
  );
}
