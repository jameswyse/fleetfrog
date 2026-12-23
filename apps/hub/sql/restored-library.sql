begin;
delete from library_versions where number is null;
delete from library_items where last_version = 0;
delete from library_removals;
update library_items set trashed_at = clock_timestamp() where trashed_at is not null;
update library_versions set trashed_at = clock_timestamp() where trashed_at is not null;
commit;
