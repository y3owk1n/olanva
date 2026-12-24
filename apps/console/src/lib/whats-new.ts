import { useState } from "react";
import { version } from "../../../../package.json";

// B383: what changed, for the people who use the console. The newest is at the top. Add one when
// something changes that a marketer would notice, in their words. Leave the old ones where they are,
// as how many there are says which someone has seen.
//   on: the day it was written
//   to: the page it is on, as in app/nav.ts
export type News = { on: string; title: string; says: string; to?: string };
export const NEWS: News[] = [
  {
    on: "2026-12-24",
    title: "A page says when it isn't up to date",
    says: "If your connection dropped, or Olanva didn't answer, an open page kept its old numbers without a word. Now a note in the corner says so, with the time they are from. It keeps trying, and goes once the page is fresh.",
    to: "performance",
  },
  {
    on: "2026-12-24",
    title: "The keyboard stays in sight",
    says: "Moving through a page with the Tab key could land on a button hidden under your unpublished changes. The page now scrolls so you always see where you are.",
    to: "spend",
  },
  {
    on: "2026-12-24",
    title: "Printed pages are easier to read",
    says: "A page came out of the printer, or as a PDF, with very small words. They are half as big again now and still fit the paper, so a long report can take one more sheet.",
    to: "performance",
  },
  {
    on: "2026-12-24",
    title: "Pressing twice adds one",
    says: "A double click on a slow connection could add a note or a client link twice, or make two keys and show you only one. It now adds one. If you use API keys or an AI assistant, look under Settings for a key you don't know and remove it.",
    to: "settings",
  },
  {
    on: "2026-12-24",
    title: "A page says when it couldn't load something",
    says: "When a part of a page didn't load, it was gone without a word, or said something untrue, such as None sent in the last day or Tool not installed. That also flashed by while a page was loading. Now it waits for the answer, and tells you if none came, with a button to try again. A page you have open also stays, with what you were typing, when the connection drops for a moment.",
    to: "destinations",
  },
  {
    on: "2026-12-24",
    title: "History says everything in words",
    says: "Who did what showed some things by a raw name, such as Share add or Test start, and someone taken out as a code. Client links, short links, page tests, landing pages, goals, notes and marked leads all read plainly now, and it fits a phone.",
    to: "history",
  },
  {
    on: "2026-12-24",
    title: "What sends each event is named the same everywhere",
    says: "On an event's page, two servers both read as Your server, and a file as csv-import. Each now has its name beside it, as on Sources.",
    to: "tracking",
  },
  {
    on: "2026-12-24",
    title: "A link to a workspace that isn't yours says so",
    says: "Opening a colleague's link to a workspace you aren't in only showed your own list, with no word on why. It now says to ask someone in it to add you.",
  },
  {
    on: "2026-12-24",
    title: "Every page fits a tablet and a phone",
    says: "On a tablet the menu took so much room that Home, Consent, Leads and Landing pages were cut off at the side. It folds away there now, as on a phone. On a phone, a test of two long page addresses, the tag to add to an ad and small pop-ups fit too.",
  },
  {
    on: "2026-12-24",
    title: "A corrected file can be chosen again",
    says: "After fixing a file and saving it under the same name, choosing it again did nothing, and the old rows went in. It is read again now. An Excel file is also told apart from a CSV, and says what to do. Under Import a file, its columns are guessed again when you say each row is an event, so an order number is known as one.",
    to: "offline",
  },
  {
    on: "2026-12-24",
    title: "An upload that stops says so",
    says: "A sales file cut off partway, such as by a restart, brought in some sales and left no trace of it. It now shows under Brought in before with how far it got, and uploading it again adds the rest without counting any twice.",
    to: "offline",
  },
  {
    on: "2026-12-24",
    title: "Companies counts every customer",
    says: "With more than 200 companies, Leads, Qualified and Customers counted and showed only those among the 200 here most lately. A customer from a while ago looked missing. Each one counts and shows them all now.",
    to: "companies",
  },
  {
    on: "2026-12-24",
    title: "A file's local phone numbers are matched before it goes in",
    says: "The preview of a file could say nobody in it was known when it had phone numbers with no country code, even with a country picked for that file's source. It counts them now, as it does once the file is in.",
    to: "offline",
  },
  {
    on: "2026-12-24",
    title: "HubSpot keeps the newest details",
    says: "When HubSpot was down for a moment, a change that had to be sent again could put an old value back over a newer one, such as a plan someone had already moved on from. The newest one stays now.",
    to: "destinations",
  },
  {
    on: "2026-12-24",
    title: "Short links work with any letters",
    says: "A short link to a page with letters such as Chinese, Arabic or é in its address could show an error instead of the page. It opens the page now, and links you have already shared work too.",
    to: "links",
  },
  {
    on: "2026-12-24",
    title: "Ad costs catch up after a break",
    says: "If an ad account was paused or disconnected for more than a month, the days before the last 30 were never read, so campaigns looked cheaper than they were. Every missed day comes in once it is read again, up to 90 days back.",
    to: "spend",
  },
  {
    on: "2026-12-24",
    title: "Local phone numbers are known when events go again",
    says: "Someone known only by a phone number with no country code, such as from a form, was left out when you sent events again and from your warehouse, even when they had agreed. They are in both from now on.",
    to: "history",
  },
  {
    on: "2026-12-24",
    title: "Offline sales opens fast",
    says: "With many visitors and many sales in a shop or over the phone, the page could take ten seconds or more. It opens in about one now.",
    to: "offline",
  },
  {
    on: "2026-12-24",
    title: "Sending again picks up where it stopped",
    says: "If Olanva restarted while it sent events again, the rest never went and History said it was running for good. It goes on now, sends nothing twice and shows how far it is.",
    to: "history",
  },
  {
    on: "2026-12-24",
    title: "Erasures finish",
    says: "Erasing someone Olanva had never seen stayed on Requested for good when you have ad audiences. It says Confirmed within the hour now, and no erasure waits while someone's data is exported.",
    to: "privacy",
  },
  {
    on: "2026-12-24",
    title: "The back button counts",
    says: "Some browsers bring a page back without loading it again, and that visit to it was missed. It counts now, so you may see a few more page views.",
    to: "landing",
  },
  {
    on: "2026-12-24",
    title: "Files straight from Excel",
    says: "Sales and people come in from a CSV with semicolons, tabs or accents, as Excel saves it in much of Europe. They were refused or misspelt before.",
    to: "offline",
  },
  {
    on: "2026-12-24",
    title: "Whole days when the clocks change",
    says: "For a few weeks after a clock change, the time Performance compares with was an hour off. It counts whole days now, as do Health and the weekly summary.",
    to: "performance",
  },
  {
    on: "2026-12-24",
    title: "Easier to read",
    says: "Faint words are darker, and screen readers say what each button and choice is for.",
  },
  {
    on: "2026-12-24",
    title: "Copy works without HTTPS",
    says: "On an Olanva opened over plain http, the Copy buttons and writing down a sale by hand did nothing. Both work now.",
  },
  {
    on: "2026-12-24",
    title: "See what changed",
    says: "After an upgrade, what is new is listed here. A dot on your account says there is something you haven't read.",
  },
  {
    on: "2026-12-23",
    title: "The first release",
    says: "See which marketing made each sale, weeks later too, and tell your ad tools so they look for more buyers like yours.",
    to: "performance",
  },
];
export const VERSION = version;
export const NOTES = `https://github.com/y3owk1n/olanva/releases/tag/v${version}`;

const KEPT = "ol-news-seen";
// How many are new to this browser. Its first visit has nothing to catch up on.
function unseen(): number {
  const seen = localStorage.getItem(KEPT);
  if (seen === null) localStorage.setItem(KEPT, String(NEWS.length));
  return seen === null ? 0 : Math.max(0, NEWS.length - Number(seen));
}
export function useNews() {
  const [fresh, setFresh] = useState(unseen);
  const read = () => {
    localStorage.setItem(KEPT, String(NEWS.length));
    setFresh(0);
  };
  return { fresh, read };
}
