// What the shop's pages share: what there is to try, and the ways to arrive. POSTER is the link on the poster in
// its window, which each page is given by the server.
const SHOP = {
  site: "/",
  wins: "Buy something",
  tries: [
    { say: "Arrive from an ad", on: "arrive", see: "performance?days=7" },
    { say: "Answer the cookie question", on: "cookies", see: "consent" },
    { say: "Buy something", on: "Order Completed", see: "performance?days=7" },
    { say: "Say how you heard of the shop", on: "Heard About Us", see: "performance?days=7" },
    { say: "Send the order back", on: "refund", see: "performance?days=7" },
    { say: "Sign in, and be a person", on: "identify", see: "profiles" },
    { say: "Buy in the store as well", on: "store", see: "offline" },
    { say: "Ask on WhatsApp", on: "WhatsApp Opened", see: "events" },
    { say: "Scan the poster, a test of two pages", on: "poster", see: "landing", href: POSTER },
    { say: "Catch a click with no code", on: "caught", see: "tracking", setUp: "tracking" },
    { say: "Compare all your clients", see: "../../results" },
  ],
  from: [
    [
      "A Google ad",
      {
        utm_source: "google",
        utm_medium: "cpc",
        utm_campaign: "houseplants",
        utm_content: "offer-10-off",
        utm_term: "easy houseplants",
        gclid: "demo-click",
      },
    ],
    [
      "A Meta ad",
      {
        utm_source: "facebook",
        utm_medium: "paid_social",
        utm_campaign: "Retargeting, all products",
        utm_content: "come-back",
      },
    ],
    ["Instagram", { utm_source: "instagram", utm_medium: "social", utm_campaign: "spring-repot" }],
    ["The newsletter", { utm_source: "newsletter", utm_medium: "email", utm_campaign: "weekly-greens" }],
    ["The poster", POSTER, "spring-window"],
  ],
};
