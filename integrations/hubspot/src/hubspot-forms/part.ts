import { onMessage, register, type Page, type PagePart } from "@olanva/plugin-kit/browser";
import type { Settings } from "./index.js";

// HubSpot's two kinds of form (developers.hubspot.com, read 2026-12-23). A new one raises an event on the
// page, and what was typed is asked of it. An older one posts a message with it all.
type NewForm = { getFormFieldValues(): Promise<{ name: string; value: unknown }[]> };
type Old = {
  type?: string;
  eventName?: string;
  id?: string;
  data?: { submissionValues?: Record<string, unknown> };
} | null;

// A new form's fields are named by their object, as 0-1/email.
function tell(page: Page, fields: { name: string; value: unknown }[]): void {
  const of = (...names: string[]) => fields.find((f) => names.includes(f.name.replace(/^.*\//, "")) && f.value)?.value;
  page.identify({
    email: of("email"),
    phone: of("phone", "mobilephone"),
    firstName: of("firstname"),
    lastName: of("lastname"),
  });
}

const part: PagePart<Settings> = {
  start(page, { event, form }) {
    // Neither says which submission it was, so a form heard of twice at once is one.
    const last = new Map<string, number>();
    const sent = (id: string): boolean => {
      if (form && id !== form) return false;
      const twice = performance.now() - (last.get(id) ?? -Infinity) < 3_000;
      last.set(id, performance.now());
      if (!twice) page.track(event, { form: "HubSpot form", ...(id && { form_id: id }) });
      return true;
    };
    addEventListener("hs-form-event:on-submission:success", (e) => {
      if (!sent((e as CustomEvent<{ formId?: string } | null>).detail?.formId ?? "")) return;
      const forms = (globalThis as { HubSpotFormsV4?: { getFormFromEvent(e: Event): NewForm | undefined } })
        .HubSpotFormsV4;
      void forms
        ?.getFormFromEvent(e)
        ?.getFormFieldValues()
        .then((fields) => tell(page, fields))
        .catch(() => undefined);
    });
    // Drawn on the page itself, so the message comes from it too.
    onMessage(["self", "*.hubspot.com", "*.hsforms.com", "*.hsforms.net"], (data) => {
      const m = data as Old;
      if (m?.type !== "hsFormCallback" || m.eventName !== "onFormSubmitted" || !sent(m.id ?? "")) return;
      tell(
        page,
        Object.entries(m.data?.submissionValues ?? {}).map(([name, value]) => ({ name, value })),
      );
    });
  },
};

register("hubspot-forms", part);
