\set ON_ERROR_STOP on
begin;
set local search_path = hub, pg_catalog, pg_temp;
select p.owner, p.session, s.session is not null as found_in_backup
from jsonb_to_recordset(:'purged_sessions'::jsonb) as p(owner text, session uuid)
left join hub.history_sessions s using (owner, session);
select hub.purge_codex_session(owner, session)
from jsonb_to_recordset(:'purged_sessions'::jsonb) as purges(owner text, session uuid);
update hub.history_access set quarantined = false;
commit;
