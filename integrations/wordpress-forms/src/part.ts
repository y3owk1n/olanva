import { register, type PagePart } from "@olanva/plugin-kit/browser";
import type { Settings } from "./index.js";

// What each form plugin says on the page once a form was sent. Contact Form 7 by an event of the browser's
// (contactform7.com/dom-events). The rest by jQuery's, which only jQuery hears: Gravity Forms
// (docs.gravityforms.com/gform_confirmation_loaded), WPForms and Elementor, whose two are from their
// scripts and tutorials and in no reference. Read 2026-12-23.
type On = (event: string, hear: (e: { target?: unknown }, ...rest: unknown[]) => void) => void;
type JQuery = (at: Document) => { on: On };

type Who = { email?: string; phone?: string };
const whoIn = (form: Element): Who => {
  const value = (selector: string) =>
    [...form.querySelectorAll<HTMLInputElement>(selector)].map((i) => i.value.trim()).find(Boolean);
  const [email, phone] = [
    value('input[type="email"], input[name*="email" i]'),
    value('input[type="tel"], input[name*="phone" i]'),
  ];
  return { ...(email && { email }), ...(phone && { phone }) };
};

const part: PagePart<Settings> = {
  start(page, { event }) {
    // As it was sent, since a plugin clears or takes away the form before it says so.
    const last = new Map<string, Who>();
    let latest: Who = {};
    const idOf = (form: Element) => form.id.replace(/^\D+/, "") || form.getAttribute("data-formid") || form.id;
    document.addEventListener(
      "submit",
      (e) => {
        if (!(e.target instanceof HTMLFormElement)) return;
        latest = whoIn(e.target);
        last.set(idOf(e.target), latest);
      },
      true,
    );
    const sent = (form: string, id: string | undefined) => {
      const who = (id && last.get(id)) || latest;
      if (Object.keys(who).length) page.identify(who);
      page.track(event, { form, ...(id && { form_id: id }) });
    };
    const formOf = (target: unknown) =>
      target instanceof Element ? (target.closest("form") ?? target.querySelector("form")) : null;
    document.addEventListener("wpcf7mailsent", (e) => {
      const form = formOf(e.target);
      if (form) latest = Object.keys(whoIn(form)).length ? whoIn(form) : latest;
      sent(
        "Contact Form 7",
        String((e as CustomEvent<{ contactFormId?: number }>).detail?.contactFormId ?? "") || undefined,
      );
    });
    const listen = () => {
      const $ = (globalThis as { jQuery?: JQuery }).jQuery;
      if (typeof $ !== "function") return;
      const on: On = (name, hear) => $(document).on(name, hear);
      on("gform_confirmation_loaded", (_e, id) => sent("Gravity Forms", id === undefined ? undefined : String(id)));
      on("wpformsAjaxSubmitSuccess", (e) =>
        sent("WPForms", formOf(e.target)?.getAttribute("data-formid") ?? undefined),
      );
      on("submit_success", (e) => {
        const form = formOf(e.target);
        if (form?.classList.contains("elementor-form")) sent(form.getAttribute("name") || "Elementor", undefined);
      });
    };
    // jQuery may come after the tag.
    if (document.readyState === "complete") listen();
    else addEventListener("load", listen);
  },
};

register("wordpress-forms", part);
