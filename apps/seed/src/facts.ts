import { sql } from "drizzle-orm";
import { asSystem, connect } from "@olanva/db";
import { landingPages, sources } from "@olanva/db";
import { and, eq } from "drizzle-orm";
import { workOut } from "@olanva/insights";

// A landing site beside the shop, with pages a campaign opens alone and one that shares its campaign.
type Whose = "shop" | "company" | "school";
const LANDING = {
  shop: {
    SITE: "https://go.fernhollow.example",
    PAGES: [
      { name: "Repotting sale", path: "/repotting", campaign: "spring-repot", of: 1 },
      { name: "Houseplants for beginners", path: "/beginners", campaign: "houseplants", of: 1 },
    ],
  },
  company: {
    SITE: "https://go.relaywork.example",
    PAGES: [
      { name: "Approvals guide", path: "/approvals", campaign: "workflow-software", of: 2 },
      { name: "For operations leaders", path: "/operations", campaign: "ops-leaders", of: 1 },
    ],
  },
  school: {
    SITE: "https://go.saltmarsh.example",
    PAGES: [{ name: "Learn to swim at any age", path: "/any-age", campaign: "learn-to-swim", of: 1 }],
  },
};
async function addLanding(db: ReturnType<typeof connect>, ws: string, whose: Whose): Promise<void> {
  const { SITE, PAGES } = LANDING[whose];
  await asSystem(db, async (tx) => {
    const [web] = await tx
      .select()
      .from(sources)
      .where(and(eq(sources.workspaceId, ws), eq(sources.type, "browser")));
    if (!web) return;
    if (!web.origins.includes(SITE))
      await tx
        .update(sources)
        .set({ origins: [...web.origins, SITE] })
        .where(eq(sources.id, web.id));
    for (const p of PAGES) {
      await tx
        .insert(landingPages)
        .values({
          workspaceId: ws,
          name: p.name,
          url: `${SITE}${p.path}`,
          site: new URL(SITE).hostname,
          path: p.path,
          createdBy: "seed",
          createdAt: new Date(),
        })
        .onConflictDoNothing();
      await tx.execute(sql`update events e set body = jsonb_set(e.body, '{context,page,url}', to_jsonb(${`${SITE}${p.path}`} || coalesce('?' || nullif(split_part(e.body->'context'->'page'->>'url', '?', 2), ''), '')))
        where e.workspace_id = ${ws} and e.source_id = ${web.id} and e.body->'context'->'campaign'->>'name' = ${p.campaign} and e.body->'context'->'page'->>'url' is not null
          and (hashtextextended(coalesce(e.profile_id::text, e.anonymous_id, e.id::text), 17) & 1023) % ${p.of} = 0`);
    }
  });
}

// Gives a seeded workspace's visits what a real one's would say: a phone or a computer, a country, the
// page they began on and which ad it was. The same person always gets the same, and an event that
// says it already is left alone. Run alone with `node src/facts.ts <workspace id>`.
export async function addFacts(url: string, ws: string, whose: Whose = "shop"): Promise<number> {
  const db = connect(url);
  const done = await asSystem(db, (tx) =>
    tx.execute(sql`
      with who as (
        select e.id, (hashtextextended(coalesce(e.profile_id::text, e.anonymous_id, e.id::text), 7) & 1023) % 100 as d, (hashtextextended(coalesce(e.profile_id::text, e.anonymous_id, e.id::text), 11) & 1023) % 100 as c,
          (hashtextextended(coalesce(e.profile_id::text, e.anonymous_id, e.id::text), 13) & 1023) % 100 as p, e.body->'context'->'campaign'->>'name' as campaign, split_part(e.body->'context'->'page'->>'url', '?', 1) as base, split_part(e.body->'context'->'page'->>'url', '?', 2) as query
        from events e join sources s on s.id = e.source_id
        where e.workspace_id = ${ws} and s.type = 'browser' and e.body->'context'->>'userAgent' is null
      ), said as (
        select id,
          case when d < 60 then 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
               when d < 65 then 'Mozilla/5.0 (Linux; Android 15; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
               else 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' end as agent,
          case when c < 56 then 'MY' when c < 78 then 'SG' when c < 88 then 'ID' when c < 95 then 'AU' else 'GB' end as country,
          case when campaign in ('houseplants', 'spring-repot') then (array['carousel-monstera', 'video-repotting', 'offer-10-off'])[1 + p % 3] when campaign in ('workflow-software', 'ops-leaders') then (array['demo-short', 'checklist', 'customer-story'])[1 + p % 3] when campaign = 'spring-greens' then (array['shelf-makeover', 'before-and-after', 'first-plant'])[1 + p % 3] when campaign = 'learn-to-swim' then (array['never-too-late', 'small-classes'])[1 + p % 2] when campaign = 'swimming-lessons' then (array['first-lesson-free', 'saturday-lanes'])[1 + p % 2] when campaign is not null then (array['top-button', 'picture'])[1 + p % 2] end as ad,
          case campaign when 'houseplants' then (array['indoor plants', 'plant delivery kl', 'easy houseplants'])[1 + p % 3] when 'workflow-software' then (array['approval workflow software', 'audit trail tool'])[1 + p % 2] when 'swimming-lessons' then (array['swimming lessons near me', 'adult swimming lessons', 'learn to swim'])[1 + p % 3] end as words,
          -- A site's root says nothing of which page, so one is given. An address of its own stays.
          regexp_replace(base, '/$', '') || case when base !~ '^https?://[^/]+/?$' then '' when campaign in ('houseplants', 'spring-repot') then (array['/collections/indoor', '/products/monstera', '/'])[1 + p % 3] when campaign in ('workflow-software', 'ops-leaders', 'audit-ready') then (array['/demo', '/pricing', '/'])[1 + p % 3] when p < 55 then '/' when p < 75 then '/blog/keep-a-monstera-alive' when p < 90 then '/collections/sale' else '/about' end || case when query = '' then '' else '?' || query end as url
        from who where base <> ''
      )
      update events e set body = jsonb_set(e.body, '{context}', (e.body->'context') || jsonb_build_object('userAgent', agent, 'location', jsonb_build_object('country', country), 'page', (e.body->'context'->'page') || jsonb_build_object('url', url))
        || case when e.body->'context' ? 'campaign' then jsonb_build_object('campaign', (e.body->'context'->'campaign') || jsonb_strip_nulls(jsonb_build_object('content', ad, 'term', words))) else '{}'::jsonb end)
      from said where said.id = e.id`),
  );
  await addLanding(db, ws, whose);
  await workOut(db, ws);
  await db.$client.end();
  return done.rowCount ?? 0;
}

const [, me, ws] = process.argv;
if (me?.endsWith("facts.ts") && ws)
  process.stdout.write(`${await addFacts(process.env["DATABASE_URL"]!, ws)} events say more now\n`);
