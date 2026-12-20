\set ON_ERROR_STOP on
begin;
lock table hub.machines in access exclusive mode;
create temporary table retained (
  id text primary key check (id = id::uuid::text)
) on commit drop;
insert into retained select json_array_elements_text(:'retained_machine_ids'::json);
do $$
begin
  if not exists (select from retained) or exists (
    select id from retained except select id from hub.machines
  ) then
    raise exception 'Supply a non-empty list of machine IDs from the restored hub.';
  end if;
end
$$;
delete from hub.machines where id not in (select id from retained) returning id;
commit;
