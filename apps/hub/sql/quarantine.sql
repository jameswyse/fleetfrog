\set ON_ERROR_STOP on
begin;
select to_regclass('hub.history_access') is not null as has_history \gset
\if :has_history
update hub.history_access set quarantined = true;
\endif
delete from hub.dashboard_sessions;
delete from hub.project_grants;
update hub.settings set auth_json = (auth_json::jsonb - 'setUpCode')::text;
select id, email, role, password_hash is not null as password_set,
       oidc_subject is not null as provider_linked,
       tailscale_login is not null as tailscale_linked
from hub.users order by id;
select coalesce((auth_json::json ->> 'passwords')::boolean, false) as passwords,
       coalesce((auth_json::json ->> 'provider')::boolean, false) as provider,
       coalesce((auth_json::json ->> 'tailscale')::boolean, false) as tailscale,
       regexp_replace(split_part(split_part(auth_json::json #>> '{oidc,issuerUrl}', '?', 1), '#', 1),
                      '^(https?://)[^/]*@', '\1', 'i') as issuer,
       auth_json::json #>> '{oidc,adminGroup}' as admin_group,
       auth_json::json #>> '{oidc,requiredGroup}' as required_group
from (select (select auth_json from hub.settings where id = 1) as auth_json) as settings;
select id, paired_at, last_seen_at from hub.machines order by id;
commit;
