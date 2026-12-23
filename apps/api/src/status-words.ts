import type { DestinationModule } from "@olanva/plugin-kit";

// Why a destination was not sent an event, in plain words.
export const SKIP_WORDS: Record<string, string> = {
  duplicate: "another copy of this event was delivered",
  "no browser for a server event": "sent from a server, so there was no page to run the tag on",
  "nothing to send for this event": "the destination has nothing to send for this event",
  filter: "the event lacks what the destination needs, such as its vendor cookies",
  condition: "the event did not meet the destination's condition for it",
  "own account": "it came from this app account, so it is not sent back",
  "plugin removed": "its plugin was removed",
};

// B129: the words a status is shown in, such as "accepted by PostHog" or "tag fired".
export function statusLabel(module: DestinationModule<any> | undefined, status: string): string {
  return status === "sent" ? (module?.sentLabel ?? "sent") : status === "fired" ? "tag fired" : status;
}
