import { sql } from "drizzle-orm";
import { asSystem, connect } from "@olanva/db";
import { workOut } from "@olanva/insights";

// Gives a seeded workspace's visits what a real one's would say: a phone or a computer, a country, the
// page they began on and which ad it was. The same person always gets the same, and an event that
// says it already is left alone. Run alone with `node src/facts.ts <workspace id>`.
export async function addFacts(url: string, ws: string): Promise<number> {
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
          case when campaign in ('houseplants', 'spring-repot') then (array['carousel-monstera', 'video-repotting', 'offer-10-off'])[1 + p % 3] when campaign in ('workflow-software', 'ops-leaders') then (array['demo-short', 'checklist', 'customer-story'])[1 + p % 3] when campaign is not null then (array['top-button', 'picture'])[1 + p % 2] end as ad,
          case campaign when 'houseplants' then (array['indoor plants', 'plant delivery kl', 'easy houseplants'])[1 + p % 3] when 'workflow-software' then (array['approval workflow software', 'audit trail tool'])[1 + p % 2] end as words,
          regexp_replace(base, '/$', '') || case when campaign in ('houseplants', 'spring-repot') then (array['/collections/indoor', '/products/monstera', '/'])[1 + p % 3] when campaign in ('workflow-software', 'ops-leaders', 'audit-ready') then (array['/demo', '/pricing', '/'])[1 + p % 3] when p < 55 then '/' when p < 75 then '/blog/keep-a-monstera-alive' when p < 90 then '/collections/sale' else '/about' end || case when query = '' then '' else '?' || query end as url
        from who where base <> ''
      )
      update events e set body = jsonb_set(e.body, '{context}', (e.body->'context') || jsonb_build_object('userAgent', agent, 'location', jsonb_build_object('country', country), 'page', (e.body->'context'->'page') || jsonb_build_object('url', url))
        || case when e.body->'context' ? 'campaign' then jsonb_build_object('campaign', (e.body->'context'->'campaign') || jsonb_strip_nulls(jsonb_build_object('content', ad, 'term', words))) else '{}'::jsonb end)
      from said where said.id = e.id`),
  );
  await workOut(db, ws);
  await db.$client.end();
  return done.rowCount ?? 0;
}

const [, me, ws] = process.argv;
if (me?.endsWith("facts.ts") && ws) process.stdout.write(`${await addFacts(process.env["DATABASE_URL"]!, ws)} events say more now\n`);
