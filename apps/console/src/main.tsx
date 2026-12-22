import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, RouterProvider } from "react-router";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ApiFailure } from "@/lib/api";
import { Shell } from "@/app/shell";
import { SignIn } from "@/pages/sign-in";
import { Workspaces } from "@/pages/workspaces";
import { ToolMaker } from "@/pages/tool-maker";
import { Gate } from "@/app/gate";
import { Accounts } from "./pages/accounts";
import { Tools } from "@/pages/tools";
import { Crashed, NotFound } from "@/pages/dead-end";
import { Home } from "@/pages/home";
import { Events, EventView } from "@/pages/events";
import { MatchingPage } from "@/pages/matching";
import { Profiles, ProfileView } from "@/pages/profiles";
import { Destinations, DestinationView } from "@/pages/destinations";
import { ConsentPage } from "@/pages/consent";
import { TrackingPage } from "@/pages/tracking";
import { TrackedEventPage } from "@/pages/tracked-event";
import { AudiencesPage } from "@/pages/audiences";
import { HealthPage } from "@/pages/health";
import { History } from "@/pages/history";
import { Settings } from "@/pages/settings";
import { ImportPage } from "@/pages/import";
import { CompaniesPage } from "@/pages/companies";
import { JourneysPage } from "@/pages/journeys";
import { FlowPage } from "@/pages/flow";
import { LinksPage } from "@/pages/links";
import { AdCostsPage } from "@/pages/ad-costs";
import { OfflinePage } from "@/pages/offline";
import { PerformancePage } from "@/pages/performance";
import { PrivacyPage } from "@/pages/privacy";
import { Sources } from "./pages/sources";
import { SourcePage } from "@/pages/source";
import "./index.css";

const queries = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      retry: (n, err) => !(err instanceof ApiFailure && err.status < 500) && n < 2,
    },
  },
});

const router = createBrowserRouter([
  {
    errorElement: <Crashed alone />,
    children: [
      { path: "/sign-in", element: <SignIn /> },
      {
        element: <Gate />,
        children: [
          { path: "/", element: <Workspaces /> },
          { path: "/accounts", element: <Accounts /> },
          { path: "/tools", element: <Tools /> },
          { path: "/tools/make", element: <ToolMaker /> },
          {
            path: "/w/:ws",
            element: <Shell />,
            children: [
              {
                // Inside the shell, so the sidebar stays when a page breaks.
                errorElement: <Crashed />,
                children: [
                  { index: true, element: <Home /> },
                  { path: "performance", element: <PerformancePage /> },
                  { path: "journeys", element: <JourneysPage /> },
                  { path: "links", element: <LinksPage /> },
                  { path: "offline", element: <OfflinePage /> },
                  { path: "ad-costs", element: <AdCostsPage /> },
                  { path: "flow", element: <FlowPage /> },
                  { path: "companies", element: <CompaniesPage /> },
                  { path: "events", element: <Events /> },
                  { path: "events/:eventId", element: <EventView /> },
                  { path: "profiles", element: <Profiles /> },
                  { path: "matching", element: <MatchingPage /> },
                  { path: "profiles/:profileId", element: <ProfileView /> },
                  { path: "destinations", element: <Destinations /> },
                  { path: "destinations/:name", element: <DestinationView /> },
                  { path: "tracking", element: <TrackingPage /> },
                  { path: "tracking/:event", element: <TrackedEventPage /> },
                  { path: "audiences", element: <AudiencesPage /> },
                  { path: "consent", element: <ConsentPage /> },
                  { path: "health", element: <HealthPage /> },
                  { path: "history", element: <History /> },
                  { path: "settings", element: <Settings /> },
                  { path: "sources", element: <Sources /> },
                  { path: "sources/:id", element: <SourcePage /> },
                  { path: "import", element: <ImportPage /> },
                  { path: "privacy", element: <PrivacyPage /> },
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
