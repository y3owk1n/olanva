import { framePath, onMessage, register, type PagePart } from "@olanva/plugin-kit/browser";
import type { Settings } from "./index.js";

// What Calendly's embed posts (help.calendly.com and developer.calendly.com, read 2026-12-22). It says
// a booking was made and its address, never by whom.
type Message = { event?: string; payload?: { invitee?: { uri?: string } } } | null;

const part: PagePart<Settings> = {
  start(page, { event }) {
    onMessage(["calendly.com"], (data, frame) => {
      const m = data as Message;
      if (m?.event !== "calendly.event_scheduled") return;
      // The calendar's address says which, such as acme/30min.
      page.track(event, { form: framePath(frame) || "Calendly" }, { dedupKey: m.payload?.invitee?.uri });
    });
  },
};

register("calendly", part);
