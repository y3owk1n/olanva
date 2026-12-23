import type { Adapter } from "@olanva/consent";

export type Kind = Adapter["adapter"];

export const TOOLS: Record<Kind, { label: string; help: string; ids?: string }> = {
  none: {
    label: "No consent banner",
    help: "Every visitor gets the purposes ticked here as the page loads. Only for sites where no law asks for consent.",
  },
  api: {
    label: "Olanva's banner, or our own",
    help: "Olanva shows a banner for you, or your site's own tells Olanva what each visitor chose.",
  },
  tcf: {
    label: "An IAB TCF banner",
    help: "Read from the banner's __tcfapi. A purpose here is granted when the visitor consents to every TCF purpose listed for it.",
    ids: "TCF purpose numbers, such as 1, 8",
  },
  gpp: {
    label: "An IAB GPP banner",
    help: "Read from the banner's __gpp. European visitors use the TCF numbers. A US visitor's opt-out of sale, sharing or targeted ads withdraws the purposes ticked below.",
    ids: "TCF purpose numbers, such as 1, 8",
  },
  gcm: {
    label: "Google consent mode",
    help: "Read from the consent calls your banner makes with gtag. A purpose here is granted when every signal listed for it is granted.",
    ids: "analytics_storage, ad_storage, ad_user_data, ad_personalization, functionality_storage, personalization_storage, security_storage",
  },
  onetrust: {
    label: "OneTrust",
    help: "Read from OneTrust's active groups. A purpose here is granted when the visitor allows every group listed for it.",
    ids: "Group ids, such as C0002",
  },
  cookiebot: {
    label: "Cookiebot",
    help: "Read from Cookiebot's consent. A purpose here is granted when every category listed for it is allowed.",
    ids: "preferences, statistics, marketing",
  },
};
