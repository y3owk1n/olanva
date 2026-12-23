import { onMessage, register, type PagePart } from "@olanva/plugin-kit/browser";
import type { Settings } from "./index.js";

// What Typeform's embed listens for (Typeform/embed, get-form-event-handler.ts, read 2026-12-23).
type Message = { type?: string; formId?: string; responseId?: string } | null;

const part: PagePart<Settings> = {
  start(page, { event, form }) {
    onMessage(["typeform.com", "*.typeform.com", "typeform.eu", "*.typeform.eu"], (data) => {
      const m = data as Message;
      if (m?.type !== "form-submit" || (form && m.formId !== form)) return;
      page.track(event, { form: "Typeform", ...(m.formId && { form_id: m.formId }) }, { dedupKey: m.responseId });
    });
  },
};

register("typeform", part);
