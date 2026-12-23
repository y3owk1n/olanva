import { register, type PagePart } from "@olanva/plugin-kit/browser";

// B373: Shopify tells of an order and not of the visit that made it, so the visitor's id goes along on the cart, as
// an attribute hidden from the buyer. A new cart comes after each order, so it is put there again now and then, and
// on the cart's own page.
const KEY = "ol_cart";
const AGAIN = 30 * 60_000;
type Shop = { Shopify?: { routes?: { root?: string } } };

const part: PagePart = {
  start(page) {
    const shop = (globalThis as Shop).Shopify;
    if (!shop) return;
    const root = shop.routes?.root ?? "/";
    page.onVisitor((id) => {
      try {
        const [had, at] = (sessionStorage.getItem(KEY) ?? "").split(" ");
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
    });
  },
};
register("shopify", part);
