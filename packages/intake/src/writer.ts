import { sql } from "drizzle-orm";
import {
  anchorKeys,
  inWorkspace,
  seal,
  sourceDays,
  sourceState,
  suppressed,
  violations,
  type Db,
  type Tx,
} from "@olanva/db";
import type { Verdict } from "@olanva/config";
import { lineAad, TAIL_CHANNEL, TAIL_LOCK, toRawLogLine, type Event, type TailSummary } from "@olanva/spec";

// Writes accepted events: dedup, the queue, the raw log and the live view (B1, B4, B7). While one
// write of a workspace is under way, the requests that come share the next, so the busier it is the
// more each write carries, and a quiet one waits for nothing. A request is answered once its own
// events are kept, never before.

export type Ready = {
  event: Event & { messageId: string };
  verdict: Verdict;
  // Its identifiers hashed, for suppression (B91), and the one its raw log line is keyed by (D12).
  hashes: string[];
  anchor: { type: string; value: string };
  // The fields its line keeps sealed (B93).
  personal: readonly string[];
  // The page source that tracked it (B340).
  via?: string | undefined;
};
export type Job = {
  source: { id: string; workspaceId: string };
  receivedAt: Date;
  ownOrigin: boolean | null;
  events: Ready[];
};
type Waiting = { job: Job; done: () => void; failed: (err: unknown) => void };

// Writes of one workspace at a time, and the most events in one.
const LANES = 2;
const MOST = 2_000;

export class Writer {
  private waiting = new Map<string, Waiting[]>();
  private running = new Map<string, number>();
  private idleAt = -Infinity;

  constructor(
    private db: Db,
    // How long nobody watching the live view is taken as still so.
    private idleMs: number,
  ) {}

  add(job: Job): Promise<void> {
    if (!job.events.length) return Promise.resolve();
    const ws = job.source.workspaceId;
    return new Promise((done, failed) => {
      const list = this.waiting.get(ws) ?? [];
      list.push({ job, done, failed });
      this.waiting.set(ws, list);
      if ((this.running.get(ws) ?? 0) < LANES) void this.run(ws);
    });
  }

  private async run(ws: string): Promise<void> {
    this.running.set(ws, (this.running.get(ws) ?? 0) + 1);
    for (let list = this.waiting.get(ws); list?.length; list = this.waiting.get(ws)) {
      let events = 0;
      const n = list.findIndex((w) => (events += w.job.events.length) > MOST);
      const part = list.splice(0, n === -1 ? list.length : Math.max(n, 1));
      try {
        await this.write(part.map((w) => w.job));
        for (const w of part) w.done();
      } catch (err) {
        // One of them can't be kept. Alone, only that one is told so.
        if (part.length === 1) part[0]!.failed(err);
        else for (const w of part) await this.write([w.job]).then(w.done, w.failed);
      }
    }
    const left = this.running.get(ws)! - 1;
    if (left) this.running.set(ws, left);
    else {
      this.running.delete(ws);
      if (!this.waiting.get(ws)?.length) this.waiting.delete(ws);
    }
  }

  // Jobs of one workspace in one transaction, so 200 means every event is queued and bound for the
  // raw log. also: more work in it, as a pull's cursor, kept only if the events are (B183). It is told how many
  // were new, as a pull reads the last few minutes again each time.
  async write(jobs: Job[], also?: (tx: Tx, fresh: number) => Promise<void>): Promise<void> {
    const ws = jobs[0]!.source.workspaceId;
    await inWorkspace(this.db, ws, async (tx) => {
      const fresh = await this.keep(tx, ws, jobs);
      await also?.(tx, fresh);
    });
  }

  private async keep(tx: Tx, ws: string, jobs: Job[]): Promise<number> {
    let rows = jobs.flatMap((job) => job.events.map((r) => ({ ...r, job })));
    // An erased person's events go nowhere, counted (B91).
    const erased = await suppressed(
      tx,
      ws,
      rows.flatMap((r) => r.hashes),
    );
    if (erased.size) {
      const dropped = new Map<string, { sourceId: string; day: string; n: number }>();
      rows = rows.filter((r) => {
        if (!r.hashes.some((h) => erased.has(h))) return true;
        const day = r.job.receivedAt.toISOString().slice(0, 10);
        const k = `${r.job.source.id}\n${day}`;
        dropped.set(k, { sourceId: r.job.source.id, day, n: (dropped.get(k)?.n ?? 0) + 1 });
        return false;
      });
      await tx
        .insert(sourceDays)
        .values(
          [...dropped.values()].map(({ sourceId, day, n }) => ({ workspaceId: ws, sourceId, day, suppressed: n })),
        )
        .onConflictDoUpdate({
          target: [sourceDays.sourceId, sourceDays.day],
          set: { suppressed: sql`${sourceDays.suppressed} + excluded.suppressed` },
        });
    }
    // The first of an id a source sends counts, within these too.
    const key = (source: string, id: string) => `${source}\n${id}`;
    const first = new Map<string, (typeof rows)[number]>();
    for (const r of rows)
      if (!first.has(key(r.job.source.id, r.event.messageId))) first.set(key(r.job.source.id, r.event.messageId), r);
    if (!first.size) return 0;
    // An id seen from this source in the last 24 hours is accepted and dropped (B7). In one order,
    // so two writes with the same ids wait for each other instead of deadlocking.
    const ids = [...first.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, r]) => r);
    const texts = (l: unknown[]) => sql`${sql.param(l)}::text[]`;
    const uuids = (l: string[]) => sql`${sql.param(l)}::uuid[]`;
    const times = (l: Date[]) => sql`${sql.param(l.map((d) => d.toISOString()))}::timestamptz[]`;
    const fresh = await tx.execute<{ source_id: string; event_id: string }>(sql`
      insert into ingest_dedup (workspace_id, source_id, event_id, received_at)
      select ${ws}, * from unnest(${uuids(ids.map((r) => r.job.source.id))}, ${texts(ids.map((r) => r.event.messageId))}, ${times(ids.map((r) => r.job.receivedAt))})
      on conflict (source_id, event_id) do update set received_at = excluded.received_at where ingest_dedup.received_at < now() - interval '24 hours'
      returning source_id, event_id`);
    if (!fresh.rows.length) return 0;
    const isFresh = new Set(fresh.rows.map((r) => key(r.source_id, r.event_id)));
    // In the order the events came, which RETURNING does not promise (B9).
    const kept = [...first.values()].filter((r) => isFresh.has(key(r.job.source.id, r.event.messageId)));
    // Personal fields sealed with the anchor's key, so erasure can shred them (D12, B93).
    const keys = await anchorKeys(
      tx,
      ws,
      kept.map((r) => r.anchor.value),
    );
    const lines = kept.map((r) => {
      const line = toRawLogLine(r.event, ws, r.job.source.id, r.job.receivedAt.toISOString(), r.anchor, r.personal);
      if (line.pii.enc === "none" && Object.keys(line.pii.data).length)
        line.pii = seal(line.pii.data, keys.get(r.anchor.value)!, lineAad(line));
      return line;
    });
    const common = (l: typeof kept) =>
      sql`${uuids(l.map((r) => r.job.source.id))}, ${times(l.map((r) => r.job.receivedAt))}`;
    // A blocked event goes to the raw log only, so the router never sees it (B60).
    const routed = kept.filter((r) => r.verdict.action !== "block");
    if (routed.length)
      await tx.execute(sql`insert into ingest_queue (workspace_id, source_id, received_at, event_id, body, own_origin)
        select ${ws}, s, a, e, b::jsonb, o from unnest(${common(routed)}, ${texts(routed.map((r) => r.event.messageId))}, ${texts(routed.map((r) => JSON.stringify(r.event)))}, ${sql.param(routed.map((r) => r.job.ownOrigin))}::boolean[]) with ordinality x(s, a, e, b, o, n) order by n`);
    await tx.execute(sql`insert into raw_outbox (workspace_id, source_id, received_at, line)
      select ${ws}, s, a, l::jsonb from unnest(${common(kept)}, ${texts(lines.map((l) => JSON.stringify(l)))}) with ordinality x(s, a, l, n) order by n`);
    await record(
      tx,
      ws,
      kept.map((r, n) => ({
        event: r.event.type === "track" ? r.event.event : "",
        sample: lines[n]!.event,
        verdict: r.verdict,
        at: r.job.receivedAt,
      })),
    );
    await heard(
      tx,
      ws,
      kept.flatMap((r) => (r.via ? [{ id: r.via, at: r.job.receivedAt }] : [])),
    );
    await this.show(tx, kept);
    return kept.length;
  }

  // For `olanva tail` and Live events (B12), sent on commit. Telling the database makes every write
  // wait for the one before, so it is only told while someone watches.
  private async show(tx: Tx, kept: { event: Event & { messageId: string }; job: Job }[]): Promise<void> {
    if (performance.now() - this.idleAt < this.idleMs) return;
    const said = kept.map(({ event, job }): string => {
      const s: TailSummary = {
        ws: job.source.workspaceId,
        src: job.source.id,
        rcv: job.receivedAt.toISOString(),
        id: event.messageId,
        type: event.type,
      };
      if (event.type === "track") s.event = event.event;
      if (event.anonymousId !== undefined) s.anonymousId = event.anonymousId;
      if (event.userId !== undefined) s.userId = event.userId;
      return JSON.stringify(s);
    });
    const watched = await tx.execute(sql`select pg_notify(${TAIL_CHANNEL}, s) from unnest(${sql.param(said)}::text[]) s
      where exists (select 1 from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database()) and classid = ${TAIL_LOCK[0]} and objid = ${TAIL_LOCK[1]} and objsubid = 2 and granted)`);
    if (!watched.rowCount) this.idleAt = performance.now();
  }
}

// B340: what each page source tracked, as its page shows. The events themselves are the website's.
async function heard(tx: Tx, workspaceId: string, from: { id: string; at: Date }[]) {
  for (const id of [...new Set(from.map((f) => f.id))].sort()) {
    const ats = from.filter((f) => f.id === id).map((f) => f.at);
    const at = ats.reduce((a, b) => (a > b ? a : b));
    await tx
      .insert(sourceDays)
      .values({ workspaceId, sourceId: id, day: at.toISOString().slice(0, 10), received: ats.length })
      .onConflictDoUpdate({
        target: [sourceDays.sourceId, sourceDays.day],
        set: { received: sql`${sourceDays.received} + excluded.received` },
      });
    await tx
      .insert(sourceState)
      .values({ workspaceId, sourceId: id, lastOkAt: at })
      .onConflictDoUpdate({ target: sourceState.sourceId, set: { lastOkAt: at } });
  }
}

// B63: violations counted per event, rule and day. The sample is the raw log's event, personal fields lifted out.
async function record(
  tx: Tx,
  workspaceId: string,
  checked: { event: string; sample: unknown; verdict: Verdict; at: Date }[],
) {
  const rows = new Map<string, typeof violations.$inferInsert>();
  for (const { event, sample, verdict, at } of checked) {
    if (verdict.action === "pass") continue;
    const day = at.toISOString().slice(0, 10);
    for (const v of verdict.violations) {
      const key = `${event}\n${v.rule}\n${day}`;
      rows.set(key, {
        workspaceId,
        event,
        rule: v.rule,
        day,
        action: verdict.action,
        message: v.message,
        count: (rows.get(key)?.count ?? 0) + 1,
        sample,
        lastSeenAt: at,
      });
    }
  }
  if (rows.size === 0) return;
  await tx
    .insert(violations)
    .values([...rows].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, r]) => r))
    .onConflictDoUpdate({
      target: [violations.workspaceId, violations.event, violations.rule, violations.day],
      set: {
        count: sql`${violations.count} + excluded.count`,
        action: sql`excluded.action`,
        message: sql`excluded.message`,
        sample: sql`excluded.sample`,
        lastSeenAt: sql`excluded.last_seen_at`,
      },
    });
}
