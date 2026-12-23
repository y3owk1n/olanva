import { fromCmp, optedOut, type CmpState, type Policy } from "@olanva/consent";

// Reads the site's CMP through its own API and reports each answer as purposes
// (prd/research.md, Consent and law). Each CMP's state counts as its answer once it
// has one: TCF after tcloaded or useractioncomplete, GPP once ready. answered marks a choice
// the visitor made, as opposed to a default the CMP or the site assumed (D31).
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
  const send = (s: CmpState, answered: boolean, signals: Record<string, unknown> = {}) =>
    report(fromCmp(p, s), { cmp: s.adapter, answered, ...signals });
  switch (p.adapter.adapter) {
    case "tcf":
      return whenPresent(
        () => typeof w["__tcfapi"] === "function",
        () =>
          w["__tcfapi"]("addEventListener", 2, (d: any, ok: boolean) => {
            if (!ok || !d) return;
            if (d.gdprApplies !== false && d.eventStatus !== "tcloaded" && d.eventStatus !== "useractioncomplete")
              return;
            // A TC string exists only once the visitor answered, now or on an earlier visit.
            const answered =
              d.gdprApplies !== false && (d.eventStatus === "useractioncomplete" || d.eventStatus === "tcloaded");
            send(
              { adapter: "tcf", gdprApplies: d.gdprApplies, consents: d.purpose?.consents ?? {} },
              answered,
              d.tcString ? { tcf: d.tcString } : {},
            );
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
            // [0] means not determined yet, and none at all is no answer either.
            if (applicable.length === 0 || (applicable.length === 1 && applicable[0] === 0)) return;
            // GPP never shows an answer, only the opt-outs the visitor made.
            const s: CmpState = { adapter: "gpp", applicable, sections: ping.parsedSections ?? {} };
            const out = optedOut(p, s);
            send(s, false, {
              ...(out.length ? { optedOut: out } : {}),
              ...(ping.gppString ? { gpp: ping.gppString } : {}),
            });
          }),
      );
    case "gcm": {
      // gtag pushes its arguments to dataLayer: ["consent", "default" | "update", {...}].
      // Polled, since Google's own scripts replace dataLayer.push. A default is the site's
      // assumption, not the visitor's answer: it counts only once wait_for_update (or half a
      // second) passes with no update, so a returning visitor's stored grant is not read as
      // a withdrawal first. A default for some regions only may give denials, never grants.
      const state: Record<string, string> = {};
      let read = 0;
      let updated = false;
      let wait: ReturnType<typeof setTimeout> | undefined;
      const report = () => send({ adapter: "gcm", state: { ...state } }, updated, { gcm: { ...state } });
      const scan = (): void => {
        const dl = w["dataLayer"];
        if (!Array.isArray(dl)) return;
        let changed = false;
        for (; read < dl.length; read++) {
          const e = dl[read];
          const args = e && typeof e === "object" ? (e as Record<number, unknown>) : undefined;
          const values = args?.[2] as Record<string, unknown> | undefined;
          if (
            !args ||
            args[0] !== "consent" ||
            (args[1] !== "default" && args[1] !== "update") ||
            !values ||
            typeof values !== "object"
          )
            continue;
          const regional = args[1] === "default" && Array.isArray(values["region"]);
          for (const [k, v] of Object.entries(values))
            if (v === "denied" || (v === "granted" && !regional)) state[k] = v;
          if (args[1] === "update") updated = true;
          else if (!updated && !wait)
            wait = setTimeout(
              () => {
                scan();
                if (!updated) report();
              },
              Math.max(500, Number(values["wait_for_update"]) || 0),
            );
          changed = true;
        }
        if (changed && updated) report();
      };
      scan();
      setInterval(scan, 250);
      return;
    }
    case "onetrust": {
      // Fired on load and on every change, with the active group ids. Before the banner is
      // answered the groups are the defaults: an answer once the banner is closed, or when
      // the defaults grant more than strictly necessary (no banner needed there).
      const read = (ids: string[]) => {
        const closed =
          typeof w["OneTrust"]?.IsAlertBoxClosed === "function" && w["OneTrust"].IsAlertBoxClosed() === true;
        if (closed || ids.some((g) => g !== "C0001")) send({ adapter: "onetrust", groups: ids }, closed);
      };
      addEventListener("OneTrustGroupsUpdated", (e) => {
        const d = (e as CustomEvent).detail;
        read(Array.isArray(d) ? d : groups(w["OnetrustActiveGroups"]));
      });
      if (groups(w["OnetrustActiveGroups"]).length) read(groups(w["OnetrustActiveGroups"]));
      return;
    }
    case "cookiebot": {
      // Before a response the consent is Cookiebot's default, not the visitor's answer.
      const read = () => {
        const c = w["Cookiebot"]?.consent;
        if (c && w["Cookiebot"].hasResponse)
          send(
            {
              adapter: "cookiebot",
              consent: { preferences: !!c.preferences, statistics: !!c.statistics, marketing: !!c.marketing },
            },
            true,
          );
      };
      for (const name of ["CookiebotOnConsentReady", "CookiebotOnAccept", "CookiebotOnDecline"])
        addEventListener(name, read);
      if (w["Cookiebot"]?.hasResponse) read();
      return;
    }
  }
}
