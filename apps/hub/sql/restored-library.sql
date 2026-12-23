begin;
alter table library_versions disable trigger library_version_removed;
delete from library_versions where number is null;
delete from library_items where last_version = 0;
alter table library_versions enable trigger library_version_removed;
update library_items set trashed_at = clock_timestamp() where trashed_at is not null;
update library_versions set trashed_at = clock_timestamp() where trashed_at is not null;
commit;
