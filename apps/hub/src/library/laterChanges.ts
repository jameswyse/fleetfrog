import type { SqlClient, Statement } from "effect/sql";

type Sql = SqlClient.SqlClient;
type Fragment = Statement.Fragment;

const isUndone = (sql: Sql, change: Fragment) => sql`(with recursive undos(id) as (
    select ${change}
    union all
    select latest.id from undos cross join lateral (
      select id from library_changes where undoes=undos.id order by sequence desc limit 1) latest
  ) select count(*)%2=0 from undos)`;

const standsAfter = (sql: Sql, sequence: Fragment) => sql`later.sequence>${sequence}
  and not exists (select 1 from library_changes undone
    where undone.id=later.undoes and undone.sequence>${sequence})
  and not ${isUndone(sql, sql`later.id`)}`;

export const stateSteps = (sql: Sql) => sql`(
  select change_id,position,item_id,name,project_before,before,after-'copiedFor' as after
  from library_change_steps where not (after ? 'copiedFor' and after-'copiedFor'='{}'::jsonb))`;

export const laterSteps = (sql: Sql, sequence: Fragment, items: Fragment) =>
  sql`select s.item_id as id from ${stateSteps(sql)} s join library_changes later
    on later.id=s.change_id
    where s.item_id in (${items}) and s.after not in ('{"pinned":true}','{"pinned":false}')
      and ${standsAfter(sql, sequence)}`;

export const laterArchives = (sql: Sql, sequence: Fragment, items: Fragment) =>
  sql`select s.item_id as id from library_change_steps s join library_changes later
    on later.id=s.change_id
    where s.item_id in (${items}) and s.after ? 'archive' and ${standsAfter(sql, sequence)}`;

export const laterVersions = (sql: Sql, sequence: Fragment, items: Fragment) =>
  sql`select v.item_id as id from library_versions v join library_changes later
    on later.id=v.change_id
    where v.item_id in (${items}) and ${standsAfter(sql, sequence)}`;
