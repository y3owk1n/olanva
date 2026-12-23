// B373: an order told of by the shop or the payment page itself says nothing of the visit that made it, so the
// visitor's id goes along: on a Shopify cart, which hides it from the buyer, and on a Stripe Payment Link.
// Only a lasting id, and only once the visitor allows one.
const KEY = "ol_cart";
const AGAIN = 30 * 60_000;
type Shop = { Shopify?: { routes?: { root?: string } } };

export function carryInto(apps: readonly string[], visitorId: () => string | undefined): () => void {
  const root = apps.includes("shopify")
    ? (globalThis as Shop).Shopify && ((globalThis as Shop).Shopify!.routes?.root ?? "/")
    : undefined;
  if (apps.includes("stripe"))
    document.addEventListener(
      "click",
      (e) => {
        const a =
          e.target instanceof Element
            ? e.target.closest<HTMLAnchorElement>('a[href^="https://buy.stripe.com/"]')
            : null;
        const id = a && visitorId();
        if (!id) return;
        const u = new URL(a.href);
        // One the site gives itself stays.
        if (u.searchParams.has("client_reference_id")) return;
        u.searchParams.set("client_reference_id", id);
        a.href = u.href;
      },
      true,
    );
  return () => {
    const id = visitorId();
    if (apps.includes("stripe") && id)
      for (const b of document.querySelectorAll("stripe-buy-button:not([client-reference-id])"))
        b.setAttribute("client-reference-id", id);
    if (root === undefined) return;
    try {
      const [had, at] = (sessionStorage.getItem(KEY) ?? "").split(" ");
      // A new cart comes after each order, so it is put there again now and then, and on the cart's own page.
      if (id ? had === id && Date.now() - Number(at) < AGAIN && !location.pathname.includes("/cart") : !had) return;
      // Kept, then taken back: off the cart again.
      sessionStorage.setItem(KEY, id ? `${id} ${Date.now()}` : "");
      void fetch(`${root}cart/update.js`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attributes: { __olanva: id ?? "" } }),
      }).catch(() => undefined);
    } catch {
      // storage this browser refuses
    }
  };
}
