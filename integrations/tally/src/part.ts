import { onMessage, register, type PagePart } from "@olanva/plugin-kit/browser";
import type { Settings } from "./index.js";

// What Tally's embed posts, as text (developers.tally.so/widgets/events, read 2026-12-23).
type Sent = {
  id?: string;
  formId?: string;
  formName?: string;
  fields?: { type?: string; answer?: { value?: unknown } }[];
};

function sentOf(data: unknown): Sent | undefined {
  if (typeof data !== "string" || !data.includes("Tally.FormSubmitted")) return undefined;
  try {
    const m = JSON.parse(data) as { event?: string; payload?: Sent };
    return m.event === "Tally.FormSubmitted" ? m.payload : undefined;
  } catch {
    return undefined;
  }
}

const part: PagePart<Settings> = {
  start(page, { event, form }) {
    onMessage(["tally.so"], (data) => {
      const sent = sentOf(data);
      if (!sent || (form && sent.formId !== form)) return;
      const answer = (type: string) => sent.fields?.find((f) => f.type === type)?.answer?.value;
      page.identify({ email: answer("INPUT_EMAIL"), phone: answer("INPUT_PHONE_NUMBER") });
      page.track(
        event,
        { form: sent.formName || "Tally", ...(sent.formId && { form_id: sent.formId }) },
        { dedupKey: sent.id },
      );
    });
  },
};

register("tally", part);
