import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { Link, useParams } from "react-router";
import { PageHeader } from "@/app/shell";
import { Activity } from "@/components/activity";
import { CodeLink } from "@/components/code-link";
import { NotCounted } from "@/components/not-counted";
import { SourceLogo } from "@/components/source-logo";
import { type Source, get } from "@/lib/api";
import { useConnectors } from "@/lib/tools";
import { Failed, useWorkspace } from "@/lib/workspace";
import { AppBody } from "@/pages/sources/app";
import { Panel } from "@/pages/sources/panel";
import { PhoneCountry } from "@/pages/sources/phone-country";
import { ServerSetup } from "@/pages/sources/server";
import { Stop } from "@/pages/sources/stop";
import { Addresses, WebsiteSetup } from "@/pages/sources/website";
import { lost } from "@/lib/missing";

// B189, B224: a source's page. A website's is its setup, with a check of the site.
export function SourcePage() {
  const { path } = useWorkspace();
  const { id } = useParams();
  // A website that never sent is polled fast, so its first visit ticks in seconds.
  const sources = useQuery({
    queryKey: ["sources", path],
    queryFn: () => get<{ sources: Source[] }>(`${path}/sources`).then((r) => r.sources),
    refetchInterval: (q) => {
      const s = q.state.data?.find((x) => x.id === id);
      return s?.type === "browser" && !s.everSent ? 5_000 : 30_000;
    },
  });
  const connectors = useConnectors();
  const source = sources.data?.find((s) => s.id === id);
  const module = connectors.data?.find((c) => c.name === source?.module);
  const failed = lost(sources, connectors);
  if (failed)
    return <Failed error={failed} retry={() => void Promise.all([sources.refetch(), connectors.refetch()])} />;
  if (!sources.data || !connectors.data) return null;
  if (!source) return <p className="text-muted-foreground">No such source.</p>;
  const lede =
    source.type === "browser"
      ? `Your website, ${source.origins.map((o) => o.replace(/^https?:\/\//, "")).join(", ")}`
      : source.type === "server"
        ? "Your server"
        : module &&
          (module.kind === "pull"
            ? `${module.title}, read every five minutes`
            : module.kind === "costs"
              ? `${module.title}, read every hour`
              : module.kind === "page"
                ? `${module.title.replace(/\?$/, "")}, on your website`
                : `${module.title}, sending to its own address`);
  return (
    <>
      <Link
        to="../../sources"
        relative="path"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Sources
      </Link>
      <PageHeader
        title={source.name}
        icon={<SourceLogo s={source} title={module?.title} className="size-12" />}
        {...(lede && { lede })}
      >
        <Activity s={source} className="text-sm" />
      </PageHeader>
      <div className="grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-4">
        {source.type === "browser" ? (
          <>
            <WebsiteSetup source={source} />
            <Addresses source={source} />
            <Panel id="not-counted" title="Left out of your numbers" lede="So a visitor is someone who might buy.">
              <NotCounted source={source} />
            </Panel>
          </>
        ) : source.type === "server" ? (
          <ServerSetup source={source} />
        ) : (
          <AppBody source={source} module={module} />
        )}
        {!source.page && <PhoneCountry source={source} />}
        {source.apart && (
          <Panel
            id="apart"
            title="Kept apart from your other one"
            lede={`Two accounts can both have an order 101. This one's orders and customers start with ${source.apart}-, so they are never mixed up.`}
          >
            <p className="text-sm">
              If this shop&apos;s own pages send orders too, ask your developer to send the order id the same way, such
              as <span className="font-mono">{source.apart}-101</span>. Otherwise each is counted twice.
            </p>
          </Panel>
        )}
        {module && (
          <div className="px-5">
            <CodeLink url={module.code} added={!!module.plugin} />
          </div>
        )}
        {source.module !== "csv" && <Stop source={source} title={module?.title} pull={module?.kind === "pull"} />}
      </div>
    </>
  );
}
