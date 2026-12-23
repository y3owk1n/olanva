import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

// B359: who made a tool, as that is all that is known of one added from a file. In a list only the third
// parties say so, as most of what is there is ours.
export function MakerBadge({ plugin, className }: { plugin: boolean; className?: string }) {
  return (
    <Badge
      variant="outline"
      title={plugin ? "Added from a file. Olanva has not looked at its code." : "Comes with Olanva."}
      className={cn("font-sans font-normal tracking-normal", className)}
    >
      {plugin ? "Third party" : "By Olanva"}
    </Badge>
  );
}
