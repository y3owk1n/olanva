import { and, eq, inArray, sql } from "drizzle-orm";
import type { IdentityRules } from "@olanva/config";
import { profileClickIds, profileConsent, traits, type Tx } from "@olanva/db";

// What the profiles of a batch hold, read once, changed in memory as each event is learned from in
// order, and written once. The rules for what wins live here and nowhere else.

type Choice = { granted: boolean; source: string; at: Date };
type Trait = { value: unknown; source: string; at: Date };
type Click = { value: string; at: Date };
export type Count = { event: string; day: string; dims: string; currency: string; value: number };

const get = <V>(m: Map<string, Map<string, V>>, p: string) => {
  let x = m.get(p);
  if (!x) m.set(p, (x = new Map()));
  return x;
};
const PARTS = ["source", "medium", "campaign", "term", "content"];
export const CAMPAIGN_TRAITS = ["first_utm_", "last_utm_"].flatMap((p) => PARTS.map((x) => p + x));

export class Known {
  private choices = new Map<string, Map<string, Choice>>();
  private traits = new Map<string, Map<string, Trait>>();
  private clicks = new Map<string, Map<string, Click>>();
  private counts = new Map<string, Count & { profile: string; n: number }>();
  private changed = { choices: new Set<string>(), traits: new Set<string>(), clicks: new Set<string>() };
  private touched = new Set<string>();

  constructor(
    private tx: Tx,
    private ws: string,
    private rules: IdentityRules,
  ) {}

  // names: the traits that could change, or every one a profile has.
  static async of(tx: Tx, ws: string, rules: IdentityRules, profiles: string[], names?: string[]): Promise<Known> {
    const k = new Known(tx, ws, rules);
    if (!profiles.length) return k;
    const mine = <T extends { workspaceId: unknown; profileId: unknown }>(t: T) =>
      and(eq(t.workspaceId as never, ws), sql`${t.profileId} = any(${sql.param(profiles)}::uuid[])`);
    for (const c of await tx.select().from(profileConsent).where(mine(profileConsent)).for("update"))
      get(k.choices, c.profileId).set(c.purpose, c);
    for (const c of await tx.select().from(profileClickIds).where(mine(profileClickIds)).for("update"))
      get(k.clicks, c.profileId).set(c.type, { value: c.value, at: c.capturedAt });
    if (names?.length !== 0)
      for (const t of await tx
        .select()
        .from(traits)
        .where(names ? and(mine(traits), inArray(traits.name, names)) : mine(traits))
        .for("update"))
        get(k.traits, t.profileId).set(t.name, t);
    return k;
  }

  // D31: the latest choice for a purpose wins.
  choose(profile: string, purpose: string, c: Choice): void {
    const cur = get(this.choices, profile).get(purpose);
    if (cur && c.at < cur.at) return;
    get(this.choices, profile).set(purpose, c);
    this.changed.choices.add(`${profile}\n${purpose}`);
  }

  granted(profile: string): string[] {
    return [...get(this.choices, profile)].filter(([, c]) => c.granted).map(([p]) => p);
  }

  // B75: a source higher in the trait's priority wins, else the later value.
  keep(profile: string, name: string, t: Trait): void {
    const cur = get(this.traits, profile).get(name);
    if (cur) {
      const [mine, theirs] = [this.rules.standing(name, t.source), this.rules.standing(name, cur.source)];
      if (mine > theirs || (mine === theirs && t.at < cur.at)) return;
    }
    get(this.traits, profile).set(name, t);
    this.changed.traits.add(`${profile}\n${name}`);
    if (!cur || JSON.stringify(cur.value) !== JSON.stringify(t.value)) this.touch(profile);
  }

  // B216: a campaign set written whole, replacing the profile's when it is earlier (first) or not
  // older (last), so a set never mixes two visits.
  keepCampaign(profile: string, prefix: string, set: Record<string, string>, source: string, at: Date): void {
    const mine = get(this.traits, profile);
    const held = [...mine].filter(([n]) => n.startsWith(prefix));
    if (held.length && (prefix === "first_utm_" ? at >= held[0]![1].at : at < held[0]![1].at)) return;
    for (const [n] of held) {
      mine.delete(n);
      this.changed.traits.add(`${profile}\n${n}`);
    }
    for (const [k, value] of Object.entries(set)) {
      mine.set(prefix + k, { value, source, at });
      this.changed.traits.add(`${profile}\n${prefix}${k}`);
    }
    this.touch(profile);
  }

  // D27: the latest click id of each kind, with when it was captured.
  click(profile: string, type: string, c: Click): void {
    const cur = get(this.clicks, profile).get(type);
    if (cur && c.at < cur.at) return;
    get(this.clicks, profile).set(type, c);
    this.changed.clicks.add(`${profile}\n${type}`);
  }

  // D25: one more of an event on its day.
  count(profile: string, r: Count): void {
    const key = [profile, r.event, r.day, r.dims, r.currency].join("\n");
    const had = this.counts.get(key);
    if (had) {
      had.n++;
      had.value += r.value;
    } else this.counts.set(key, { ...r, profile, n: 1 });
  }

  // The profile changed, for the warehouse's profiles table (B104).
  touch(profile: string): void {
    this.touched.add(profile);
  }

  async flush(): Promise<void> {
    const { tx, ws } = this;
    const uuids = (l: string[]) => sql`${sql.param(l)}::uuid[]`;
    const texts = (l: string[]) => sql`${sql.param(l)}::text[]`;
    const times = (l: Date[]) => sql`${sql.param(l.map((d) => d.toISOString()))}::timestamptz[]`;
    // In one order, so two that write the same rows wait for each other instead of deadlocking.
    const pairs = (s: Set<string>) =>
      [...s].sort().map((k) => [k.slice(0, k.indexOf("\n")), k.slice(k.indexOf("\n") + 1)] as const);

    const choices = pairs(this.changed.choices).map(([p, purpose]) => ({
      p,
      purpose,
      ...this.choices.get(p)!.get(purpose)!,
    }));
    if (choices.length)
      await tx.execute(sql`insert into profile_consent (workspace_id, profile_id, purpose, granted, source, at)
        select ${ws}, * from unnest(${uuids(choices.map((c) => c.p))}, ${texts(choices.map((c) => c.purpose))}, ${sql.param(choices.map((c) => c.granted))}::boolean[], ${texts(choices.map((c) => c.source))}, ${times(choices.map((c) => c.at))})
        on conflict (workspace_id, profile_id, purpose) do update set granted = excluded.granted, source = excluded.source, at = excluded.at`);

    const all = pairs(this.changed.traits).map(([p, name]) => ({ p, name, now: this.traits.get(p)?.get(name) }));
    const gone = all.filter((t) => !t.now);
    const kept = all.filter((t) => t.now) as { p: string; name: string; now: Trait }[];
    if (gone.length)
      await tx.execute(
        sql`delete from traits t using unnest(${uuids(gone.map((t) => t.p))}, ${texts(gone.map((t) => t.name))}) x(p, n) where t.workspace_id = ${ws} and t.profile_id = x.p and t.name = x.n`,
      );
    if (kept.length)
      await tx.execute(sql`insert into traits (workspace_id, profile_id, name, value, source, at)
        select ${ws}, p, n, v::jsonb, s, a from unnest(${uuids(kept.map((t) => t.p))}, ${texts(kept.map((t) => t.name))}, ${texts(kept.map((t) => JSON.stringify(t.now.value)))}, ${texts(kept.map((t) => t.now.source))}, ${times(kept.map((t) => t.now.at))}) x(p, n, v, s, a)
        on conflict (workspace_id, profile_id, name) do update set value = excluded.value, source = excluded.source, at = excluded.at`);

    const clicks = pairs(this.changed.clicks).map(([p, type]) => ({ p, type, ...this.clicks.get(p)!.get(type)! }));
    if (clicks.length)
      await tx.execute(sql`insert into profile_click_ids (workspace_id, profile_id, type, value, captured_at)
        select ${ws}, * from unnest(${uuids(clicks.map((c) => c.p))}, ${texts(clicks.map((c) => c.type))}, ${texts(clicks.map((c) => c.value))}, ${times(clicks.map((c) => c.at))})
        on conflict (workspace_id, profile_id, type) do update set value = excluded.value, captured_at = excluded.captured_at`);

    const counts = [...this.counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, c]) => c);
    if (counts.length)
      await tx.execute(sql`insert into rollups (workspace_id, profile_id, event, day, dims, currency, count, value_sum)
        select ${ws}, * from unnest(${uuids(counts.map((c) => c.profile))}, ${texts(counts.map((c) => c.event))}, ${texts(counts.map((c) => c.day))}::date[], ${texts(counts.map((c) => c.dims))}, ${texts(counts.map((c) => c.currency))}, ${sql.param(counts.map((c) => c.n))}::int[], ${sql.param(counts.map((c) => c.value))}::float8[])
        on conflict (workspace_id, profile_id, event, day, dims, currency) do update set count = rollups.count + excluded.count, value_sum = rollups.value_sum + excluded.value_sum`);

    if (this.touched.size)
      await tx.execute(
        sql`update profiles set updated_at = now() where workspace_id = ${ws} and id = any(${uuids([...this.touched].sort())})`,
      );
    this.changed = { choices: new Set(), traits: new Set(), clicks: new Set() };
    this.counts.clear();
    this.touched.clear();
  }
}
