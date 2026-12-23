// What the demo sites share: the cookie bar, and a panel with what to try and each thing sent to Olanva,
// with whether it arrived. It watches the tag from outside, so the tag runs as it does on any site.
(() => {
  const COOKIES = "demo-cookies";
  const LOG = "demo-log";
  const DONE = "demo-done";
  const read = (store, k, or) => {
    try {
      return JSON.parse(store.getItem(k)) ?? or;
    } catch {
      return or;
    }
  };
  // Newest first. Kept for the tab, so coming from an ad still shows what came before.
  let rows = read(sessionStorage, LOG, []);
  let words = {};
  // What there is to try on this site, and what was, kept until this is a new visitor.
  let tries = [];
  let site = "/";
  let done = read(localStorage, DONE, {});
  let consoleUrl = "";
  let answer = read(localStorage, COOKIES, null);

  // The tag's own requests say what arrived.
  const settle = (ids, state) => {
    for (const r of rows) if (ids.includes(r.id) && r.state !== "arrived") r.state = state;
    draw();
  };
  const seen = (body) => {
    const batch = JSON.parse(body).batch ?? [];
    // Something the page itself never called, such as a click Olanva was told to catch.
    for (const e of batch)
      if (!rows.some((r) => r.id === e.messageId))
        add(e.messageId, e.event ?? e.type, e.properties ?? {}, "sending", true);
    return batch.map((e) => e.messageId);
  };
  const realFetch = window.fetch;
  window.fetch = async (url, init) => {
    if (!String(url).endsWith("/v1/batch")) return realFetch(url, init);
    const ids = seen(init.body);
    try {
      const res = await realFetch(url, init);
      settle(ids, res.ok ? "arrived" : "failed");
      return res;
    } catch (err) {
      settle(ids, "failed");
      throw err;
    }
  };

  // A thing tried is ticked by the event it makes, or by its name when it makes none.
  function did(name, props = {}) {
    for (const t of tries)
      if (t.on === name && (!t.when || t.when(props)) && !done[site]?.includes(t.say)) {
        done = { ...done, [site]: [...(done[site] ?? []), t.say] };
        localStorage.setItem(DONE, JSON.stringify(done));
        guide();
      }
  }

  const NAMES = { page: "Page view", identify: "Gave their details" };
  function add(id, name, props, state, caught = false) {
    rows = [
      {
        id,
        name: NAMES[name] ?? name,
        says: words[name]?.(props) ?? (caught ? "Caught on the page" : name),
        state,
        at: Date.now(),
      },
      ...rows,
    ].slice(0, 30);
    if (caught && name !== "page" && !words[name]) did("caught");
    did(name, props);
    draw();
  }
  // Something that happened here and was sent nowhere.
  function note(text) {
    rows = [{ id: `note-${Date.now()}`, name: "On this page only", says: text, state: "here" }, ...rows].slice(0, 30);
    did("held");
    draw();
  }
  // The business's own server says something happened, as a till or a CRM does. The page never sends it.
  async function desk(does, data, says) {
    const id = `desk-${Date.now()}`;
    rows = [{ id, name: "From the business's own server", says, state: "sending" }, ...rows].slice(0, 30);
    draw();
    const row = () => rows.find((r) => r.id === id);
    try {
      const res = await realFetch("/desk", {
        method: "POST",
        body: JSON.stringify({ does, path: location.pathname, visitor: olanva.visitorId?.(), ...data }),
      });
      if (!res.ok) throw new Error();
      const sent = (await res.json()).id;
      Object.assign(row() ?? {}, { id: sent, state: "arrived" });
      did(does);
    } catch {
      Object.assign(row() ?? {}, { state: "lost" });
    }
    draw();
  }

  const STATE = {
    waiting: "Waits for your cookie answer",
    sending: "On its way",
    arrived: "Arrived",
    failed: "Didn't arrive, and is tried again",
    left: "Sent as the page closed",
    here: "Held back until you said yes to marketing",
    lost: "Didn't arrive. Is the collector running?",
  };
  // The tag sends what is left as a page goes. This listens first, as it was here first.
  addEventListener("pagehide", () => {
    for (const r of rows) if (r.state === "waiting" || r.state === "sending") r.state = "left";
    draw();
  });
  const SITES = { "/": "A shop", "/company": "A software company", "/school": "A swimming school" };
  const el = (tag, props = {}, ...children) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...children);
    return e;
  };
  let panel;
  let shown = new Set(rows.map((r) => r.id));
  function draw() {
    try {
      sessionStorage.setItem(LOG, JSON.stringify(rows));
    } catch {}
    if (!panel) return;
    const waiting = rows.filter((r) => r.state === "waiting").length;
    panel.querySelector("[data-summary]").textContent = waiting
      ? `${waiting} ${waiting === 1 ? "thing waits" : "things wait"} until you answer the cookie question. Nothing leaves this page before that.`
      : rows.length
        ? "Each thing you do here, as it reaches your workspace."
        : "Do something on the page, and it shows up here.";
    panel.querySelector("[data-rows]").replaceChildren(
      ...rows.map((r) => {
        const li = el("li", { className: `${r.state}${shown.has(r.id) ? "" : " new"}` });
        const state = el("span", { className: "state", textContent: STATE[r.state] });
        li.append(
          el("span", { className: "dot", ariaHidden: "true" }),
          el(
            "span",
            { className: "says" },
            el("b", { textContent: r.says }),
            el("code", { textContent: r.name }),
            state,
          ),
        );
        if (r.state === "arrived")
          state.append(" ", el("a", { href: `${consoleUrl}/events/${r.id}`, target: "olanva", textContent: "See it" }));
        return li;
      }),
    );
    shown = new Set(rows.map((r) => r.id));
  }

  // The list of things to try, each with where to see it in the console once it is done.
  function guide() {
    const box = panel?.querySelector("[data-tries]");
    if (!box) return;
    const ticked = done[site] ?? [];
    const count = tries.filter((t) => t.on);
    panel.querySelector("[data-count]").textContent =
      `${count.filter((t) => ticked.includes(t.say)).length} of ${count.length}`;
    box.replaceChildren(
      ...tries.map((t) => {
        const ok = ticked.includes(t.say);
        const li = el("li", { className: ok ? "ok" : "" });
        li.append(el("span", { className: "tick", ariaHidden: "true" }), el("span", { textContent: t.say }));
        if (ok) li.append(el("span", { className: "sr", textContent: ", done" }));
        if (t.see && (ok || !t.on))
          li.append(el("a", { href: `${consoleUrl}/${t.see}`, target: "olanva", textContent: "See it" }));
        else if (t.href) li.append(el("a", { href: t.href, textContent: "Go" }));
        else if (t.setUp)
          li.append(el("a", { href: `${consoleUrl}/${t.setUp}`, target: "olanva", textContent: "Set it up" }));
        return li;
      }),
    );
  }

  // The site's own memory of the answer. A real banner keeps it too, and tells the tag on every page.
  function choose(purposes) {
    did("cookies");
    answer = purposes;
    localStorage.setItem(COOKIES, JSON.stringify(purposes));
    for (const r of rows) if (r.state === "waiting") r.state = "sending";
    void olanva.consent(purposes);
    bar();
    draw();
  }
  // Olanva's own banner asks when the workspace has it, and then this page's doesn't.
  let banner;
  function withBanner(theirs) {
    banner = theirs;
    localStorage.removeItem(COOKIES);
    answer = theirs.answer ?? null;
    const real = theirs.choose;
    theirs.choose = (purposes) => {
      real(purposes);
      did("cookies");
      answer = theirs.answer;
      for (const r of rows) if (r.state === "waiting") r.state = "sending";
      bar();
      draw();
    };
  }
  const ANSWERS = [
    ["Accept all", ["analytics", "marketing", "personalization"]],
    ["Only analytics", ["analytics"]],
    ["Refuse all", []],
  ];
  const called = () => ANSWERS.find(([, p]) => JSON.stringify(p) === JSON.stringify(answer))?.[0];
  function bar(open = !answer) {
    document.querySelector(".cookies").hidden = !open || !!banner;
    document.querySelector("[data-cookies]").textContent = answer
      ? ({
          "Accept all": "All cookies accepted",
          "Only analytics": "Only analytics cookies",
          "Refuse all": "Cookies refused",
        }[called()] ?? `Only ${answer.join(" and ")}`)
      : "Not answered yet";
  }

  async function forget() {
    await realFetch("/forget", { method: "POST" });
    localStorage.removeItem(COOKIES);
    localStorage.removeItem(DONE);
    for (const k of Object.keys(localStorage)) if (k.startsWith("ol_")) localStorage.removeItem(k);
    sessionStorage.clear();
    rows = [];
    location.href = site;
  }

  // A button that says what it did, then is itself again.
  function said(button, text) {
    button.dataset.was ??= button.textContent;
    button.textContent = text;
    button.classList.add("done");
    clearTimeout(button.timer);
    button.timer = setTimeout(() => ((button.textContent = button.dataset.was), button.classList.remove("done")), 1400);
  }

  function start(options) {
    const from = new URLSearchParams(location.search).get("utm_campaign");
    const label = from && options.from.find(([, tags, campaign]) => (campaign ?? tags.utm_campaign) === from)?.[0];
    // How this page was reached goes with its first page view.
    let landed = !!label;
    words = { page: () => `Opened ${document.title}`, identify: (_, t) => "Left an email", ...options.words };
    consoleUrl = options.console;
    site = options.site ?? "/";
    tries = options.tries;
    const opened = words.page;
    words.page = (p) => {
      const says = landed ? `Came from ${label[0].toLowerCase()}${label.slice(1)}` : opened(p);
      landed = false;
      return says;
    };
    for (const method of ["track", "page", "identify"]) {
      const real = olanva[method].bind(olanva);
      olanva[method] = (...args) => {
        const id = real(...args);
        if (method === "identify") did("identify");
        add(id, method === "track" ? args[0] : method, args[1] ?? {}, answer ? "sending" : "waiting");
        return id;
      };
    }
    panel = el("aside", { className: "panel", ariaLabel: "What Olanva hears" });
    panel.innerHTML = `
      <details class="tries" open><summary><h2>Things to try</h2> <span data-count></span></summary><ul data-tries></ul></details>
      <header><h2>What Olanva hears</h2><p data-summary></p></header>
      <ol data-rows aria-live="polite"></ol>
      <div class="tools">
        <p>Arrive again as if from</p>
        <div class="from"></div>
        <p class="hint" hidden></p>
        <p class="line"><span data-cookies></span> <button type="button" data-change>Change</button></p>
        <p class="line"><button type="button" data-forget>Be a new visitor</button></p>
        <p class="line">Try ${Object.entries(SITES)
          .filter(([path]) => path !== site)
          .map(([path, name]) => `<a href="${path}">${name[0].toLowerCase()}${name.slice(1)}</a>`)
          .join(" or ")}</p>
        <p class="line"><a href="${consoleUrl}/events" target="olanva">Watch in the console</a></p>
      </div>`;
    for (const [label, tags, campaign] of options.from) {
      const a = el("a", {
        href: typeof tags === "string" ? tags : `${site}?${new URLSearchParams(tags)}`,
        textContent: label,
      });
      if (from && (campaign ?? tags.utm_campaign) === from) a.setAttribute("aria-current", "true");
      panel.querySelector(".from").append(a);
    }
    if (label) {
      const hint = panel.querySelector(".hint");
      hint.hidden = false;
      hint.append(
        `${options.wins}, and `,
        el("a", { href: `${consoleUrl}/performance?days=7`, target: "olanva", textContent: "Performance" }),
        ` credits ${label[0].toLowerCase()}${label.slice(1)}, under the campaign ${from}.`,
      );
      did("arrive");
    }
    panel.querySelector("[data-change]").onclick = () => (banner ? banner.open() : bar(true));
    panel.querySelector("[data-forget]").onclick = () => void forget();
    const cookies = el("section", { className: "cookies", ariaLabel: "Cookies" });
    cookies.append(
      el("p", { textContent: "May we count your visit, and show you ads that fit?" }),
      el(
        "div",
        {},
        ...ANSWERS.map(([label, purposes]) =>
          el("button", { type: "button", textContent: label, onclick: () => choose(purposes) }),
        ),
      ),
    );
    document.querySelector(".stage").append(panel);
    document.body.append(cookies);
    olanva.plugin?.("consent-banner", withBanner);
    if (answer && !banner) void olanva.consent(answer);
    bar();
    draw();
    guide();
    olanva.page();
  }

  window.demo = { start, said, desk, note, did };
})();
