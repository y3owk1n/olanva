import { register, type PagePart } from "@olanva/plugin-kit/browser";
import type { Settings } from "./index.js";

// Links that open a chat with a business (faq.whatsapp.com/5913398998672934, read 2026-12-23), and the
// two older addresses many sites still use.
const HOSTS = new Set(["wa.me", "api.whatsapp.com", "web.whatsapp.com"]);

// The link with the code in its message, the link as it is when it takes no message, or nothing when
// it opens no chat with the business.
function coded(href: string, hello: string, code: string): string | undefined {
  if (!URL.canParse(href, location.href)) return undefined;
  const url = new URL(href, location.href);
  if (url.protocol !== "whatsapp:" && !HOSTS.has(url.hostname)) return undefined;
  // WhatsApp's own short links hold their message.
  if (/^\/(message|qr)\//.test(url.pathname)) return href;
  // With no number it shares the page with a friend.
  if (!url.searchParams.get("phone") && !/^\/\+?\d+/.test(url.pathname)) return undefined;
  const text = url.searchParams.get("text")?.trim() || hello;
  if (text.includes(code)) return url.href;
  url.searchParams.set("text", `${text} (Ref ${code})`);
  // WhatsApp shows a + as it is, so a space is %20.
  url.search = [...url.searchParams].map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
  return url.href;
}

const part: PagePart<Settings> = {
  start(page, { event, hello }) {
    const code = page.code();
    const opened = (href: string): string => {
      const to = coded(href, hello, code);
      if (to === undefined) return href;
      // Once a page, however often it is tapped.
      page.track(event, { code }, { dedupKey: code });
      return to;
    };
    const tapped = (e: MouseEvent) => {
      const a = e.composedPath().find((x): x is HTMLAnchorElement => x instanceof HTMLAnchorElement && !!x.href);
      if (!a) return;
      const to = opened(a.href);
      if (to !== a.href) a.href = to;
    };
    addEventListener("click", tapped, true);
    // The middle button opens a new tab.
    addEventListener("auxclick", (e) => e.button === 1 && tapped(e), true);
    // A chat bubble often opens its link by script.
    const open = window.open;
    window.open = (url, ...rest) => open.call(window, url === undefined ? url : opened(String(url)), ...rest);
  },
};

register("whatsapp", part);
