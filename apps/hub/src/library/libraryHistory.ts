import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  entriesPerPage,
  LibraryAuthor,
  type LibraryHistory,
  type LibraryTreeRead,
} from "@fleetfrog/protocol/library/libraryEntries";
import { LibraryItemMissing } from "@fleetfrog/protocol/library/libraryItem";

import { isoTime } from "../history/sessionHeader.ts";
import { snapshot } from "../persistence/transaction.ts";
import { laterSteps, laterVersions, stateSteps } from "./laterChanges.ts";
import { libraryReader } from "./libraryAccess.ts";
import { versionSource } from "./libraryAuthors.ts";
import { ItemState } from "./libraryTree.ts";
import { openLibrary } from "./openLibrary.ts";

type Did = LibraryHistory["changes"][number]["what"][number];

const Versions = Schema.Array(Schema.Tuple([Schema.Int, Schema.Boolean]));

const State = Schema.Struct({
  ...ItemState.fields,
  versions: Schema.optionalKey(Versions),
});
type State = typeof State.Type;

const decodeChanges = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      change: Schema.String,
      at: Schema.String,
      note: Schema.NullOr(Schema.String),
      by: LibraryAuthor,
      order: Schema.Finite,
      version: Schema.NullOr(Schema.Int),
      canUndo: Schema.Boolean,
      saved: Schema.Array(
        Schema.Struct({ id: Schema.String, name: Schema.String, isFirst: Schema.Boolean }),
      ),
      steps: Schema.Array(
        Schema.Struct({
          id: Schema.NullOr(Schema.String),
          name: Schema.String,
          before: Schema.NullOr(State),
          after: State,
        }),
      ),
    }),
  ),
);

const decodeFolders = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
);

type Step = Effect.Success<ReturnType<typeof decodeChanges>>[number]["steps"][number];

function describeState(
  before: State,
  after: State,
  nameOf: (folder: string | null | undefined) => string | null,
): readonly Omit<Did, "id" | "name">[] {
  const kept = after.trashed ?? after.released;

  return [
    ...(kept === undefined && after.versions === undefined
      ? []
      : [
          {
            did:
              (kept ?? after.versions?.some(([, trashed]) => trashed))
                ? ("removed" as const)
                : ("restored" as const),
          },
        ]),
    ...(after.archive === undefined
      ? []
      : [{ did: after.archive === null ? ("unarchived" as const) : ("archived" as const) }]),
    ...(after.parent === undefined || kept === true
      ? []
      : [{ did: "moved" as const, from: nameOf(before.parent), to: nameOf(after.parent) }]),
    ...(after.name === undefined
      ? []
      : [{ did: "renamed" as const, from: before.name ?? null, to: after.name }]),
    ...(after.description === undefined ? [] : [{ did: "described" as const }]),
    ...(after.pinned === undefined
      ? []
      : [{ did: after.pinned ? ("pinned" as const) : ("unpinned" as const) }]),
    ...(after.keepTogether === undefined &&
    after.opensTo === undefined &&
    after.pageStorage === undefined
      ? []
      : [{ did: "changed settings" as const }]),
    ...(after.icon === undefined
      ? []
      : [{ did: "changed settings" as const, setting: "icon" as const }]),
  ];
}

function describeStep(
  { id, name, before, after }: Step,
  nameOf: (folder: string | null | undefined) => string | null,
): readonly Did[] {
  if (before === null) {
    return [{ id, name, did: "added" }];
  }

  return Object.keys(after).length === 0
    ? [{ id, name, did: "removed" }]
    : describeState(before, after, nameOf).map((did) => ({ id, name, ...did }));
}

export const readHistory = Effect.fn("Library.history")(function* ({
  id,
  after,
  limit = entriesPerPage,
}: LibraryTreeRead["History"]) {
  const reader = yield* libraryReader;
  const caller = yield* CurrentCaller;
  const sql = yield* SqlClient.SqlClient;
  const { author } = yield* versionSource();
  const canEdit = caller._tag === "Owner" || caller.access === "edit";

  const tables = sql`with ${openLibrary(sql, reader)}`;

  const [found] = yield* sql`${tables} select 1 from items i
    where i.id=${id} ${reader.trash ? sql`` : sql`and not i.in_trash`}`;

  if (!found) {
    return yield* new LibraryItemMissing();
  }

  const gone = reader.projects === "all" ? sql`or s.item_id is null` : sql``;
  const inReach = reader.projects === "all" ? sql`` : sql`and not i.in_trash`;

  const sequence = sql`c.sequence`;

  const stepsHere = sql`(s.item_id in (select id from scope)
    or (s.before->>'parent')::uuid in (select id from scope where is_folder)
      and (s.item_id in (select id from items i where true ${inReach}) ${gone}))`;

  const canReadNote =
    reader.projects === "all"
      ? sql`true`
      : sql`(exists (select 1 from library_versions where change_id=c.id
            and item_id in (select id from scope) and trashed_at is null and not released)
          or c.kind<>'save' and exists (
            select 1 from ${stateSteps(sql)} s where s.change_id=c.id and ${stepsHere}))`;

  const rows = yield* sql`${tables}, scope as materialized (
      select i.id,i.is_folder from items i left join folders f on f.id=i.parent_id
      where (i.id=${id} or ${id}::uuid=any(f.inside)) ${inReach}
    ), involved as materialized (
      select v.change_id as id from library_versions v where v.item_id in (select id from scope)
      union
      select s.change_id from ${stateSteps(sql)} s join library_changes c on c.id=s.change_id
      where c.owner=${reader.owner} and ${stepsHere}
    ), page as (
      select c.* from library_changes c where c.id in (select id from involved)
        ${after === undefined ? sql`` : sql`and c.sequence<${after}`}
      order by c.sequence desc limit ${limit + 1}
    )
    select c.id as change,${isoTime(sql, sql`c.at`)} as at,
      case when ${canReadNote} then c.note end as note,${author} as by,
      c.sequence::float8 as "order",
      (select max(number) from library_versions where change_id=c.id and item_id=${id}) as version,
      ${canEdit} and c.kind<>'save' and not exists (
        select 1 from ${stateSteps(sql)} own left join library_items i on i.id=own.item_id
        where own.change_id=c.id and (own.item_id is null and own.before->>'removed' is null
          or (own.after->>'pinned')::boolean<>i.pinned
          or exists (${laterSteps(sql, sequence, sql`own.item_id,(own.before->>'removed')::uuid`)}))
      ) and not exists (
        select 1 from ${stateSteps(sql)} own left join items i on i.id=own.item_id
          left join folders was on was.id=(own.before->>'parent')::uuid
          cross join lateral (select case when own.before->'parent' is null then i.project
            else was.project end as project,coalesce(i.project,(select project from folders
              where id=i.last_folder and not i.is_folder and (i.trashed_at is not null
                or i.released))) as now) back
        where own.change_id=c.id and own.before is not null
          and (i.id is not null or own.before->>'removed' is not null)
          and own.before->'released' is distinct from 'true'
          and (own.before->>'parent' is null or was.id is not null)
          and (back.project is distinct from own.project_before
            or i.id is not null and back.project is not null
              and back.project is distinct from back.now)
      ) and not exists (
        select 1 from library_versions own where own.change_id=c.id and (
          exists (${laterSteps(sql, sequence, sql`own.item_id`)})
          or own.path is not null
            and exists (${laterVersions(sql, sequence, sql`own.item_id`)}))
      ) as "canUndo",
      coalesce((select json_agg(json_build_object('id',s.id,'name',s.title,'isFirst',v.number=1)
          order by s.title)
        from library_versions v join items s on s.id=v.item_id
        where v.change_id=c.id and v.item_id in (select id from scope)
          and (v.path is not null or v.item_id=${id}
            and not exists (select 1 from library_versions where change_id=c.id
              and path is not null))),'[]') as saved,
      coalesce((select json_agg(json_build_object('id',s.item_id,'name',s.name,
          'before',s.before,'after',s.after) order by s.position)
        from ${stateSteps(sql)} s where s.change_id=c.id and ${stepsHere}),'[]') as steps
    from page c join items i on i.id=${id} order by c.sequence desc`.pipe(
    Effect.flatMap(decodeChanges),
  );

  const page = rows.slice(0, limit);

  const parents = page.flatMap(({ steps }) =>
    steps.flatMap(({ before, after: now }) => [before?.parent ?? [], now.parent ?? []].flat()),
  );

  const folders = new Map(
    (yield* sql`${tables} select id,names[cardinality(names)] as name from folders
      where id=any(${[...new Set(parents)]}::uuid[])`.pipe(Effect.flatMap(decodeFolders))).map(
      (folder) => [folder.id, folder.name],
    ),
  );

  const nameOf = (folder: string | null | undefined) => folders.get(folder ?? "") ?? null;

  return {
    changes: page.map(({ saved, steps, ...change }) => {
      const created = new Set(steps.flatMap((step) => (step.before === null ? step.id : [])));

      return {
        ...change,
        what: [
          ...saved.flatMap(({ id: item, name, isFirst }): Did | readonly Did[] =>
            created.has(item) ? [] : { id: item, name, did: isFirst ? "added" : "updated" },
          ),
          ...steps.flatMap((step) => describeStep(step, nameOf)),
        ],
      };
    }),
    next: rows.length > limit ? (page.at(-1)?.order ?? null) : null,
  };
}, snapshot);
