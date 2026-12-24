import { StrictMode, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, Navigate, RouterProvider } from "react-router";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ApiFailure } from "@/lib/api";
import { queryCache } from "@/lib/missing";
import { SignIn } from "@/pages/sign-in";
import { Gate } from "@/app/gate";
import { Crashed, NotFound } from "@/pages/dead-end";
import "./lib/look";
import "./index.css";

const queries = new QueryClient({
  queryCache,
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      retry: (n, err) => !(err instanceof ApiFailure && err.status < 500) && n < 2,
    },
  },
});

// Leaving a page also stops its files, which is no reason to load anything again. A download looks
// like leaving too, so it doesn't count for long.
let leaving = false;
addEventListener("beforeunload", () => {
  leaving = true;
  setTimeout(() => (leaving = false), 3_000);
});
// B313: a newer version went live since this tab was opened, and the page asked for has a new file
// name. Loading it afresh, where they were going, gets the new one. Once, so a page that is really
// broken still says so.
function afresh(): boolean {
  if (leaving) return true;
  const last = Number(sessionStorage.getItem("afresh"));
  if (Date.now() - last < 10_000) return false;
  sessionStorage.setItem("afresh", String(Date.now()));
  const to = router.state.navigation.location ?? router.state.location;
  location.replace(`${to.pathname}${to.search}${to.hash}`);
  return true;
}
// Each page is its own file, fetched when first opened, so signing in loads only what it shows.
const page = <N extends string>(load: () => Promise<Record<N, ComponentType>>, name: N) => ({
  lazy: async () => {
    try {
      return { Component: (await load())[name] };
    } catch (err) {
      // Never settles, as the page it was for is going away.
      if (afresh()) return new Promise<never>(() => {});
      throw err;
    }
  },
});

const router = createBrowserRouter([
  {
    errorElement: <Crashed alone />,
    hydrateFallbackElement: <></>,
    children: [
      { path: "/sign-in", element: <SignIn /> },
      { path: "/start", ...page(() => import("@/pages/start"), "Start") },
      { path: "/s/:token", ...page(() => import("@/pages/shared"), "Shared") },
      {
        element: <Gate />,
        children: [
          { path: "/", ...page(() => import("@/pages/workspaces"), "Workspaces") },
          { path: "/results", ...page(() => import("@/pages/results"), "Results") },
          { path: "/groups/:id", ...page(() => import("@/pages/group"), "GroupPage") },
          { path: "/accounts", ...page(() => import("@/pages/accounts"), "Accounts") },
          { path: "/tools", ...page(() => import("@/pages/tools"), "Tools") },
          { path: "/tools/make", ...page(() => import("@/pages/tools/maker"), "ToolMaker") },
          {
            path: "/w/:ws",
            ...page(() => import("@/app/shell"), "Shell"),
            children: [
              {
                // Inside the shell, so the sidebar stays when a page breaks.
                errorElement: <Crashed />,
                children: [
                  { index: true, ...page(() => import("@/pages/home"), "Home") },
                  { path: "performance", ...page(() => import("@/pages/performance"), "PerformancePage") },
                  { path: "journeys", ...page(() => import("@/pages/journeys"), "JourneysPage") },
                  { path: "leads", ...page(() => import("@/pages/leads"), "LeadsPage") },
                  { path: "landing", ...page(() => import("@/pages/landing"), "LandingPages") },
                  { path: "links", ...page(() => import("@/pages/links"), "LinksPage") },
                  { path: "offline", ...page(() => import("@/pages/offline"), "OfflinePage") },
                  { path: "spend", ...page(() => import("@/pages/ad-costs"), "AdCostsPage") },
                  // Where it was, before ad blockers were seen to stop it.
                  { path: "ad-costs", element: <Navigate to="../spend" relative="path" replace /> },
                  { path: "flow", ...page(() => import("@/pages/flow"), "FlowPage") },
                  { path: "companies", ...page(() => import("@/pages/companies"), "CompaniesPage") },
                  { path: "events", ...page(() => import("@/pages/events"), "Events") },
                  { path: "events/:eventId", ...page(() => import("@/pages/events"), "EventView") },
                  { path: "profiles", ...page(() => import("@/pages/profiles"), "Profiles") },
                  { path: "matching", ...page(() => import("@/pages/matching"), "MatchingPage") },
                  { path: "profiles/:profileId", ...page(() => import("@/pages/profiles"), "ProfileView") },
                  { path: "destinations", ...page(() => import("@/pages/destinations"), "Destinations") },
                  { path: "destinations/:name", ...page(() => import("@/pages/destinations/view"), "DestinationView") },
                  { path: "tracking", ...page(() => import("@/pages/tracking"), "TrackingPage") },
                  { path: "tracking/:event", ...page(() => import("@/pages/tracked-event"), "TrackedEventPage") },
                  { path: "audiences", ...page(() => import("@/pages/audiences"), "AudiencesPage") },
                  { path: "consent", ...page(() => import("@/pages/consent"), "ConsentPage") },
                  { path: "health", ...page(() => import("@/pages/health"), "HealthPage") },
                  { path: "history", ...page(() => import("@/pages/history"), "History") },
                  { path: "settings", ...page(() => import("@/pages/settings"), "Settings") },
                  { path: "sources", ...page(() => import("@/pages/sources"), "Sources") },
                  { path: "sources/:id", ...page(() => import("@/pages/sources/source"), "SourcePage") },
                  { path: "import", ...page(() => import("@/pages/import"), "ImportPage") },
                  { path: "privacy", ...page(() => import("@/pages/privacy"), "PrivacyPage") },
                  { path: "*", element: <NotFound /> },
                ],
              },
            ],
          },
        ],
      },
      { path: "*", element: <NotFound alone /> },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queries}>
      <TooltipProvider>
        <RouterProvider router={router} />
        {/* Bottom right, above the draft bar, so a toast never covers a page's header actions. */}
        <Toaster position="bottom-right" offset={{ bottom: 112, right: 24 }} mobileOffset={{ bottom: 128 }} />
      </TooltipProvider>
    </QueryClientProvider>
  </StrictMode>,
);
