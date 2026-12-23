import { framePath, onMessage, register, type PagePart } from "@olanva/plugin-kit/browser";
import type { Settings } from "./index.js";

// What Cal.com's embed posts (calcom/cal.com, packages/embeds/embed-core, read 2026-12-23). Newer ones say a
// booking twice, by its old name and its new, with the same uid.
type Message = { originator?: string; type?: string; data?: { uid?: string; booking?: { uid?: string } } } | null;

const part: PagePart<Settings> = {
  start(page, { event, address }) {
    onMessage(["cal.com", "*.cal.com", "cal.eu", "*.cal.eu", ...(address ? [address] : [])], (data, frame) => {
      const m = data as Message;
      if (m?.originator !== "CAL" || (m.type !== "bookingSuccessfulV2" && m.type !== "bookingSuccessful")) return;
      const uid = m.data?.uid ?? m.data?.booking?.uid;
      if (!uid) return;
      // The calendar's address says which, such as acme/30min. Its title names who booked, so it's left out.
      page.track(event, { form: framePath(frame).replace(/\/embed$/, "") || "Cal.com" }, { dedupKey: uid });
    });
  },
};

register("calcom", part);
