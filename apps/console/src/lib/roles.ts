import type { Role } from "@/lib/api";

export const ROLE: Record<Role, string> = {
  owner: "Owner",
  marketer: "Marketer",
  privacy: "Privacy",
  viewer: "Viewer",
  reports: "Reports",
};
export const ROLE_MAY: Record<Role, string> = {
  owner: "Everything, including people and sources",
  marketer: "Edits and publishes",
  privacy: "Reads, and erases people",
  viewer: "Reads everything",
  reports: "Reads the reports, never who anyone is",
};
// B307: the pages of the reports role. The api refuses it every other one.
export const REPORT_PAGES = ["performance", "journeys", "landing", "spend"];
