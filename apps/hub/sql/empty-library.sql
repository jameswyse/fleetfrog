begin;
update library_storage set claimed = false;
delete from library_versions where number is null;
delete from library_items where last_version = 0;
delete from library_removals;
update library_files set missing = true;
commit;
