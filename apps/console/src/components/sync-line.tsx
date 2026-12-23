import type { AudienceStatus } from "@/lib/api";

// One audience at one destination: the vendor's own words and figures, and when it last synced.
export function SyncLine({ name, d }: { name: string; d: AudienceStatus["destinations"][number] }) {
  return (
    <div className="rounded-md border px-4 py-3">
      <p className="font-medium">{name}</p>
      {d.lastError ? (
        <p role="alert" className="mt-1 text-sm text-fault">
          {d.lastError}
        </p>
      ) : null}
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Vendor says</dt>
        <dd>
          {d.vendor
            ? [
                d.vendor.status,
                d.vendor.size && `about ${d.vendor.size} people`,
                d.vendor.matchRate && `${d.vendor.matchRate} matched`,
                skipped(d.vendor.detail) && `${skipped(d.vendor.detail)} not added, as the tool does not have them yet`,
              ]
                .filter(Boolean)
                .join(", ")
            : "Nothing yet"}
        </dd>
        <dt className="text-muted-foreground">Last synced</dt>
        <dd>{d.lastSyncAt ? new Date(d.lastSyncAt).toLocaleString() : "Not yet"}</dd>
      </dl>
    </div>
  );
}

// D29: people an engagement tool did not have, which a sync never adds.
const skipped = (detail: unknown) =>
  detail && typeof detail === "object" && "skipped" in detail ? Number(detail.skipped) : 0;
