\set ON_ERROR_STOP on
begin;
set local search_path = hub, pg_catalog, pg_temp;
select convert_from(decode(:'machines_base64','base64'),'UTF8') as retained_machine_ids,
       convert_from(decode(:'purges_base64','base64'),'UTF8') as purged_sessions \gset
lock table hub.machines in access exclusive mode;
create temporary table retained (
  id text primary key check (id = id::uuid::text)
) on commit drop;
insert into retained select json_array_elements_text(:'retained_machine_ids'::json);
do $$
begin
  if exists (
    select id from retained except select id from hub.machines
  ) then
    raise exception 'Supply only machine IDs from the restored hub.';
  end if;
end
$$;
delete from hub.machines where id not in (select id from retained) returning id;
select p.owner, p.session, s.session is not null as found_in_backup
from jsonb_to_recordset(:'purged_sessions'::jsonb) as p(owner text, session uuid)
left join hub.history_sessions s using (owner, session);
select hub.purge_codex_session(owner, session)
from jsonb_to_recordset(:'purged_sessions'::jsonb) as purges(owner text, session uuid);
update hub.history_access set quarantined = false;
commit;
