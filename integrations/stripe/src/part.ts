import { register, type PagePart } from "@olanva/plugin-kit/browser";

// B373: Stripe tells of a payment and not of the visit that made it, so the visitor's id goes along on a Payment Link
// and a buy button. One the site gives itself stays.
const part: PagePart = {
  start(page) {
    let visitor: string | undefined;
    page.onVisitor((id) => {
      visitor = id;
      if (id)
        for (const b of document.querySelectorAll("stripe-buy-button:not([client-reference-id])"))
          b.setAttribute("client-reference-id", id);
    });
    document.addEventListener(
      "click",
      (e) => {
        const a =
          e.target instanceof Element
            ? e.target.closest<HTMLAnchorElement>('a[href^="https://buy.stripe.com/"]')
            : null;
        if (!a || !visitor) return;
        const u = new URL(a.href);
        if (u.searchParams.has("client_reference_id")) return;
        u.searchParams.set("client_reference_id", visitor);
        a.href = u.href;
      },
      true,
    );
  },
};
register("stripe", part);
