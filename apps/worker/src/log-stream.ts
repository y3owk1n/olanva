import { and, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { decryptSecrets } from "@olanva/config";
import { asSystem, logStream, type Db } from "@olanva/db";
import { sendLog, type LogEntry } from "@olanva/insights";

const MOST = 500;
// An entry is left this long before it is taken. Ids are given out before a change is kept, so one
// just ahead of another could still be on its way, and would be stepped over.
const SETTLE = 10_000;
const LEASE = 60_000;

// B314: what was written since the last entry taken, both logs in one line by time. The address
// moves on only once it has taken them, so nothing is lost, and one can come twice.
export async function streamLog(deps: {
  db: Db;
  now: () => Date;
  secretKey: Buffer;
  fetch?: typeof fetch;
}): Promise<number> {
  const now = deps.now();
  const [s] = await asSystem(deps.db, (tx) =>
    tx
      .update(logStream)
      .set({ leasedUntil: new Date(now.getTime() + LEASE) })
      .where(and(lte(logStream.nextAt, now), or(isNull(logStream.leasedUntil), lt(logStream.leasedUntil, now))))
      .returning(),
  );
  if (!s) return 0;
  const until = new Date(now.getTime() - SETTLE).toISOString();
  const rows = (
    await asSystem(deps.db, (tx) =>
      tx.execute<{
        log: "install" | "workspace";
        n: string;
        at: string;
        who: string | null;
        action: string;
        about: string | null;
        address: string | null;
        workspace: string | null;
        detail: unknown;
      }>(sql`
        select * from (
          (select 'install' as log, id as n, at, actor as who, action, target as about, ip as address, null as workspace, detail from security_log where id > ${s.securityId} and at <= ${until}::timestamptz order by id limit ${MOST})
          union all
          (select 'workspace', a.id, a.at, a.actor, a.action, a.target, null, w.name, a.detail from audit_log a join workspaces w on w.id = a.workspace_id where a.id > ${s.auditId} and a.at <= ${until}::timestamptz order by a.id limit ${MOST})
        ) x order by at, log, n`),
    )
  ).rows;
  const free = { leasedUntil: null };
  if (!rows.length) {
    await asSystem(deps.db, (tx) => tx.update(logStream).set(free).where(eq(logStream.id, s.id)));
    return 0;
  }
  const entries: LogEntry[] = rows.map(({ log, n, at, ...e }) => ({
    id: `${log}-${n}`,
    at: new Date(at).toISOString(),
    ...e,
  }));
  const value = s.secret ? (decryptSecrets(deps.secretKey, s.secret)["value"] ?? null) : null;
  const r = await sendLog(deps.fetch ?? fetch, { url: s.url, header: s.header, value }, entries);
  const last = (log: string, had: number) =>
    Math.max(had, ...rows.filter((x) => x.log === log).map((x) => Number(x.n)));
  await asSystem(deps.db, (tx) =>
    tx
      .update(logStream)
      .set(
        r.ok
          ? {
              ...free,
              securityId: last("install", s.securityId),
              auditId: last("workspace", s.auditId),
              lastSentAt: now,
              lastError: null,
              tries: 0,
            }
          : {
              ...free,
              lastError: r.why,
              tries: s.tries + 1,
              nextAt: new Date(now.getTime() + Math.min(600_000, 10_000 * 2 ** s.tries)),
            },
      )
      // Sent somewhere else since: what it says is of the old address.
      .where(and(eq(logStream.id, s.id), eq(logStream.url, s.url))),
  );
  return r.ok ? entries.length : 0;
}
