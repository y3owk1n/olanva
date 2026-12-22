import { StrictMode, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, RouterProvider } from "react-router";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ApiFailure } from "@/lib/api";
import { SignIn } from "@/pages/sign-in";
import { Gate } from "@/app/gate";
import { Crashed, NotFound } from "@/pages/dead-end";
import "./lib/look";
import "./index.css";

const queries = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      retry: (n, err) => !(err instanceof ApiFailure && err.status < 500) && n < 2,
    },
  },
});

// Each page is its own file, fetched when first opened, so signing in loads only what it shows.
const page = <N extends string>(load: () => Promise<Record<N, ComponentType>>, name: N) => ({ lazy: async () => ({ Component: (await load())[name] }) });
// A newer version went live since this tab was opened, and the page asked for has a new file name.
// Leaving a page also stops its files, and a reload then would stop where they are going.
let leaving = false;
addEventListener("beforeunload", () => (leaving = true));
addEventListener("pageshow", () => (leaving = false));
addEventListener("vite:preloadError", (e) => {
  if (leaving) return;
  const last = Number(sessionStorage.getItem("reloaded"));
  if (Date.now() - last < 10_000) return;
  sessionStorage.setItem("reloaded", String(Date.now()));
  e.preventDefault();
  location.reload();
});

const router = createBrowserRouter([
  {
    errorElement: <Crashed alone />,
    hydrateFallbackElement: <></>,
    children: [
      { path: "/sign-in", element: <SignIn /> },
      {
        element: <Gate />,
        children: [
          { path: "/", ...page(() => import("@/pages/workspaces"), "Workspaces") },
          { path: "/results", ...page(() => import("@/pages/results"), "Results") },
          { path: "/groups/:id", ...page(() => import("@/pages/group"), "GroupPage") },
          { path: "/accounts", ...page(() => import("@/pages/accounts"), "Accounts") },
          { path: "/tools", ...page(() => import("@/pages/tools"), "Tools") },
          { path: "/tools/make", ...page(() => import("@/pages/tool-maker"), "ToolMaker") },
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
                  { path: "links", ...page(() => import("@/pages/links"), "LinksPage") },
                  { path: "offline", ...page(() => import("@/pages/offline"), "OfflinePage") },
                  { path: "ad-costs", ...page(() => import("@/pages/ad-costs"), "AdCostsPage") },
                  { path: "flow", ...page(() => import("@/pages/flow"), "FlowPage") },
                  { path: "companies", ...page(() => import("@/pages/companies"), "CompaniesPage") },
                  { path: "events", ...page(() => import("@/pages/events"), "Events") },
                  { path: "events/:eventId", ...page(() => import("@/pages/events"), "EventView") },
                  { path: "profiles", ...page(() => import("@/pages/profiles"), "Profiles") },
                  { path: "matching", ...page(() => import("@/pages/matching"), "MatchingPage") },
                  { path: "profiles/:profileId", ...page(() => import("@/pages/profiles"), "ProfileView") },
                  { path: "destinations", ...page(() => import("@/pages/destinations"), "Destinations") },
                  { path: "destinations/:name", ...page(() => import("@/pages/destinations"), "DestinationView") },
                  { path: "tracking", ...page(() => import("@/pages/tracking"), "TrackingPage") },
                  { path: "tracking/:event", ...page(() => import("@/pages/tracked-event"), "TrackedEventPage") },
                  { path: "audiences", ...page(() => import("@/pages/audiences"), "AudiencesPage") },
                  { path: "consent", ...page(() => import("@/pages/consent"), "ConsentPage") },
                  { path: "health", ...page(() => import("@/pages/health"), "HealthPage") },
                  { path: "history", ...page(() => import("@/pages/history"), "History") },
                  { path: "settings", ...page(() => import("@/pages/settings"), "Settings") },
                  { path: "sources", ...page(() => import("@/pages/sources"), "Sources") },
                  { path: "sources/:id", ...page(() => import("@/pages/source"), "SourcePage") },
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
