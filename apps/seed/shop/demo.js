// What the demo sites share: the cookie bar, and a panel that shows each thing sent to Olanva and
// whether it arrived. It watches the tag from outside, so the tag runs as it does on any site.
(() => {
  const COOKIES = "demo-cookies";
  const LOG = "demo-log";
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
    draw();
  }

  const STATE = {
    waiting: "Waits for your cookie answer",
    sending: "On its way",
    arrived: "Arrived",
    failed: "Didn't arrive, and is tried again",
    left: "Sent as the page closed",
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

  // The site's own memory of the answer. A real banner keeps it too, and tells the tag on every page.
  function choose(purposes) {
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
    for (const k of Object.keys(localStorage)) if (k.startsWith("ol_")) localStorage.removeItem(k);
    sessionStorage.clear();
    rows = [];
    location.href = location.pathname;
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
    const label = options.from.find(([, tags]) => tags.utm_campaign === from)?.[0];
    // How this page was reached goes with its first page view.
    let landed = !!label;
    words = { page: () => `Opened ${document.title}`, identify: (_, t) => "Left an email", ...options.words };
    consoleUrl = options.console;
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
        add(id, method === "track" ? args[0] : method, args[1] ?? {}, answer ? "sending" : "waiting");
        return id;
      };
    }
    panel = el("aside", { className: "panel", ariaLabel: "What Olanva hears" });
    panel.innerHTML = `
      <header><h2>What Olanva hears</h2><p data-summary></p></header>
      <ol data-rows aria-live="polite"></ol>
      <div class="tools">
        <p>Arrive again as if from</p>
        <div class="from"></div>
        <p class="hint" hidden></p>
        <p class="line"><span data-cookies></span> <button type="button" data-change>Change</button></p>
        <p class="line"><button type="button" data-forget>Be a new visitor</button></p>
        <p class="line">Try ${Object.entries(SITES)
          .filter(([path]) => path !== location.pathname)
          .map(([path, name]) => `<a href="${path}">${name[0].toLowerCase()}${name.slice(1)}</a>`)
          .join(" or ")}</p>
        <p class="line"><a href="${consoleUrl}/events" target="olanva">Watch in the console</a></p>
      </div>`;
    for (const [label, tags] of options.from) {
      const a = el("a", { href: `${location.pathname}?${new URLSearchParams(tags)}`, textContent: label });
      if (tags.utm_campaign === from) a.setAttribute("aria-current", "true");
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
    olanva.page();
  }

  window.demo = { start, said };
})();
