import { fromCmp, type CmpState, type Policy } from "@fluxwren/consent";

// Reads the site's CMP through its own API and reports each answer as purposes
// (prd/research.md, Consent and law). Each CMP's state counts as its answer once it
// has one: TCF after tcloaded or useractioncomplete, GPP once ready.
type Report = (purposes: string[], signals: Record<string, unknown>) => void;
const w = window as unknown as Record<string, any>;

// CMP scripts may load after this one. Looks for 30 seconds.
function whenPresent(found: () => boolean, then: () => void) {
  if (found()) return then();
  let tries = 0;
  const t = setInterval(() => {
    if (found()) {
      clearInterval(t);
      then();
    } else if (++tries > 300) clearInterval(t);
  }, 100);
}

const groups = (s: unknown) => (typeof s === "string" ? s.split(",").filter(Boolean) : []);

export function watchCmp(p: Policy, report: Report) {
  const send = (s: CmpState, signals: Record<string, unknown> = {}) => report(fromCmp(p, s), { cmp: s.adapter, ...signals });
  switch (p.adapter.adapter) {
    case "tcf":
      return whenPresent(
        () => typeof w["__tcfapi"] === "function",
        () =>
          w["__tcfapi"]("addEventListener", 2, (d: any, ok: boolean) => {
            if (!ok || !d) return;
            if (d.gdprApplies !== false && d.eventStatus !== "tcloaded" && d.eventStatus !== "useractioncomplete") return;
            send({ adapter: "tcf", gdprApplies: d.gdprApplies, consents: d.purpose?.consents ?? {} }, d.tcString ? { tcf: d.tcString } : {});
          }),
      );
    case "gpp":
      return whenPresent(
        () => typeof w["__gpp"] === "function",
        () =>
          w["__gpp"]("addEventListener", (e: any, ok: boolean) => {
            const ping = e?.pingData;
            if (!ok || ping?.signalStatus !== "ready") return;
            const applicable: number[] = ping.applicableSections ?? [];
            // [0] means not determined yet.
            if (applicable.length === 1 && applicable[0] === 0) return;
            send({ adapter: "gpp", applicable, sections: ping.parsedSections ?? {} }, ping.gppString ? { gpp: ping.gppString } : {});
          }),
      );
    case "gcm": {
      // gtag pushes its arguments to dataLayer: ["consent", "default" | "update", {...}].
      // Polled, since Google's own scripts replace dataLayer.push.
      const state: Record<string, string> = {};
      let read = 0;
      let seen = false;
      const scan = () => {
        const dl = w["dataLayer"];
        if (!Array.isArray(dl)) return;
        let changed = false;
        for (; read < dl.length; read++) {
          const e = dl[read];
          if (!e || e[0] !== "consent" || (e[1] !== "default" && e[1] !== "update") || typeof e[2] !== "object") continue;
          for (const [k, v] of Object.entries(e[2] as object)) if (v === "granted" || v === "denied") state[k] = v;
          seen = changed = true;
        }
        if (seen && changed) send({ adapter: "gcm", state: { ...state } }, { gcm: { ...state } });
      };
      scan();
      setInterval(scan, 250);
      return;
    }
    case "onetrust":
      // Fired on load and on every change, with the active group ids.
      addEventListener("OneTrustGroupsUpdated", (e) => {
        const d = (e as CustomEvent).detail;
        send({ adapter: "onetrust", groups: Array.isArray(d) ? d : groups(w["OnetrustActiveGroups"]) });
      });
      if (groups(w["OnetrustActiveGroups"]).length) send({ adapter: "onetrust", groups: groups(w["OnetrustActiveGroups"]) });
      return;
    case "cookiebot": {
      const read = () => {
        const c = w["Cookiebot"]?.consent;
        if (c) send({ adapter: "cookiebot", consent: { preferences: !!c.preferences, statistics: !!c.statistics, marketing: !!c.marketing } });
      };
      for (const name of ["CookiebotOnConsentReady", "CookiebotOnAccept", "CookiebotOnDecline"]) addEventListener(name, read);
      if (w["Cookiebot"]?.hasResponse) read();
      return;
    }
  }
}
