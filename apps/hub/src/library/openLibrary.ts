import { isoTime } from "../history/sessionHeader.ts";

import type { SqlClient, Statement } from "effect/sql";

import type { LibraryReader } from "./libraryAccess.ts";

type Sql = SqlClient.SqlClient;
export type LibraryReach = Pick<LibraryReader, "owner" | "projects">;
type FileReach = Pick<LibraryReader, "projects" | "excludeTrash">;

export const marks = {
  kept: (sql: Sql) => sql`i.keep_together`,
  archive: (sql: Sql) => sql`i.archived_at is not null`,
  trash: (sql: Sql) => sql`(i.trashed_at is not null or i.released)`,
};

const marked = (sql: Sql, on: Statement.Fragment) => sql`case when ${on} then i.id end`;

const withoutFolder = (sql: Sql) => sql`(f.in_trash and ${marks.archive(sql)})`;

const fromFolder = (sql: Sql, column: Statement.Fragment) =>
  sql`case when not ${withoutFolder(sql)} then ${column} end`;

export function openLibrary(sql: Sql, { owner, projects }: LibraryReach) {
  const kept = marks.kept(sql);
  const archived = marks.archive(sql);
  const trashed = marks.trash(sql);

  return sql`recursive folders as (
      select i.id,i.project_id as project,array[coalesce(i.name,p.saved::json->>'name','')] as names,
        array[i.id] as inside,${marked(sql, kept)} as kept,${marked(sql, archived)} as archived,
        ${marked(sql, trashed)} as trashed,
        ${kept} as in_kept,${archived} as in_archive,${trashed} as in_trash
      from library_items i left join projects p using(owner,project_id)
      where i.owner=${owner} and i.is_folder and i.parent_id is null
        ${projects === "all" ? sql`` : sql`and i.project_id=any(${projects}::text[])`}
      union all
      select i.id,f.project,f.names||i.name,f.inside||i.id,
        coalesce(${fromFolder(sql, sql`f.kept`)},${marked(sql, kept)}),
        coalesce(${fromFolder(sql, sql`f.archived`)},${marked(sql, archived)}),
        coalesce(${fromFolder(sql, sql`f.trashed`)},${marked(sql, trashed)}),
        f.in_kept and not ${withoutFolder(sql)} or ${kept},f.in_archive or ${archived},
        f.in_trash and not ${archived} or ${trashed}
      from folders f join library_items i on i.parent_id=f.id where i.is_folder
    ), items as not materialized (
      select i.*,coalesce(f.project,i.project_id) as project,coalesce(f.names,'{}') as names,
        coalesce(i.name,(select names[1] from folders where id=i.id)) as title,
        ${fromFolder(sql, sql`f.kept`)} as kept_in,
        coalesce(${fromFolder(sql, sql`f.archived`)},${marked(sql, archived)}) as archived,
        coalesce(${fromFolder(sql, sql`f.trashed`)},${marked(sql, trashed)}) as trashed,
        coalesce(f.in_kept and not ${withoutFolder(sql)},false) as in_kept,
        (coalesce(f.in_archive,false) or ${archived}) as in_archive,
        (coalesce(f.in_trash and not ${archived},false) or ${trashed}) as in_trash
      from library_items i left join folders f on f.id=i.parent_id
      where i.owner=${owner} and (f.id is not null or ${
        projects === "all"
          ? sql`i.parent_id is null`
          : sql`i.parent_id is null and i.project_id=any(${projects}::text[])`
      })
    )`;
}

export const isWhole = (sql: Sql) => sql`((not i.is_folder or i.keep_together) and not i.in_kept)`;

export const hasVersions = (sql: Sql) => sql`(not i.is_folder or i.keep_together)`;

export const latestVersion = (sql: Sql) => sql`cross join lateral (
    select * from library_versions
    where item_id=i.id and trashed_at is null and not released order by number desc limit 1
  ) v join library_changes c on c.id=v.change_id`;

export const visibleComments = (sql: Sql, { projects, excludeTrash }: FileReach) =>
  projects === "all" && !excludeTrash
    ? sql`library_comments`
    : sql`(select c.* from library_comments c where c.version is null or exists (
        select 1 from library_versions v where v.item_id=c.item_id and v.number=c.version
          and v.trashed_at is null and not v.released))`;

export const filesIn = (
  sql: Sql,
  { projects, excludeTrash }: FileReach,
  version: Statement.Fragment,
) => sql`(
    select s.id,s.item_id as file,s.number,0 as position,substring(s.path from '[^/]+$') as path,
      s.size::float8 as size,s.sha256,s.body,s.visible_text,s.missing
    from library_versions s where s.id=${version} and s.path is not null
    union all
    select s.id,l.file_id,s.number,l.position,l.path,coalesce(s.size,0)::float8,
      coalesce(s.sha256,''),s.body,s.visible_text,coalesce(s.missing,true)
    from library_folder_files l left join library_versions s on s.id=l.file_version_id
    where l.version_id=${version}
      ${
        excludeTrash
          ? sql`and s.trashed_at is null and not s.released and exists (
              select 1 from items o where o.id=l.file_id and not o.in_trash)`
          : projects === "all"
            ? sql``
            : sql`and s.trashed_at is null and not s.released and exists (
              select 1 from library_items o join library_versions w on w.id=l.version_id
                left join folders f on f.id=o.parent_id
              where o.id=l.file_id and (o.left_out_of=w.item_id
                or o.trashed_at is null and not o.released and f.id is not null
                  and (o.archived_at is not null or not f.in_trash)))`
      }
  )`;

export const totalsOf = (
  sql: Sql,
  reach: FileReach,
  version: Statement.Fragment,
) => sql`cross join lateral (
    select coalesce(sum(f.size),0)::float8 as size,count(*)::integer as files,
      coalesce(bool_or(f.missing),false) as missing
    from ${filesIn(sql, reach, version)} f
  ) t`;

export const hasPreview = (
  sql: Sql,
  reach: FileReach,
  version: Statement.Fragment,
) => sql`(exists (select 1 from library_previews where version_id=${version}) and not exists (
    select 1 from library_folder_files where version_id=${version} and position not in (
      select f.position from ${filesIn(sql, reach, version)} f)))`;

export const folderInProject = (sql: Sql) =>
  sql`case when i.project is not null then nullif(array_to_string(i.names[2:],'/'),'') end`;

const lastReplacement = (sql: Sql) => sql`(
    with recursive replacements as (
      select a.replaced_by as item,1 as step where a.replaced_by is not null
      union all
      select next.replaced_by,step+1 from replacements r
        join library_archives next on next.item_id=r.item
      where next.replaced_by is not null
    ) cycle item set looped using seen
    select json_build_object('item',i.id,'title',i.title,'archived',i.in_archive)
    from replacements r join items i on i.id=r.item
    where not i.in_trash order by r.step desc limit 1)`;

export const describeArchived = (sql: Sql) =>
  sql`(select json_build_object('at',${isoTime(sql, sql`k.archived_at`)},'reason',a.reason,
      'replacement',${lastReplacement(sql)})
    from library_items k left join library_archives a on a.item_id=k.id where k.id=i.archived)`;
