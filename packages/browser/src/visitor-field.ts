// B202: a form's hidden field, named in a CRM source's settings, carries the visitor's id, so the
// record the form makes links to this visitor's profile. Only a hidden field, only with the
// identity purpose granted, and only a lasting id (never the page's own).
export function fillVisitorFields(names: string[], visitorId: () => string | undefined): void {
  if (names.length === 0) return;
  const fill = (e: Event) => {
    const form = e.target instanceof Element ? e.target.closest("form") : null;
    const id = form && visitorId();
    if (!id) return;
    for (const name of names) {
      for (const el of form.querySelectorAll(`input[type="hidden"][name="${CSS.escape(name)}"]`))
        (el as HTMLInputElement).value = id;
    }
  };
  // Focus too, for forms that read their fields in a click handler before any submit.
  for (const type of ["focusin", "submit"]) document.addEventListener(type, fill, true);
}
