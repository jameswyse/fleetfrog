import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { assert } from "ubqtest";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { LibraryRefused, SaveToLibrary } from "@fleetfrog/protocol/library/libraryChanges";
import { libraryUploadsPath, LibrarySave } from "@fleetfrog/protocol/library/libraryItem";

import { AuditLog } from "../activity/auditLog.ts";
import { upgradedTestDatabase } from "../persistence/migrations/testDatabaseUpgrade.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { LibrarySettingsStore } from "../settings/librarySettingsStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { folderStorage } from "./folderStorage.ts";
import { receiveFile, saveToLibrary, startItemSave } from "./libraryUploads.ts";
import { organizeLibrary, undoInLibrary } from "./organizeLibrary.ts";
import { describe, type Contents } from "./testLibrary.ts";

import type { OrganizeStep, UndoInLibrary } from "@fleetfrog/protocol/library/libraryChanges";

export const owner = UserId.make(randomUUID());
export const orchard = randomUUID();
export const barn = randomUUID();

const agent = randomUUID();

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`insert into users(id,email,display_name,role,created_at)
    values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
  yield* sql`insert into project_grants(owner,id,access,label)
    values (${owner},${agent},'edit','Shed')`;
  yield* sql`insert into projects(owner,project_id,saved)
    values (${owner},${orchard},'{"name":"Orchard"}'),(${owner},${barn},'{"name":"Barn"}')`;
});

const libraryDirectory = Layer.unwrap(
  Effect.gen(function* () {
    const folder = yield* Effect.acquireRelease(
      Effect.promise(() => fs.mkdtemp(path.join(tmpdir(), "fleetfrog-library-tree-"))),
      (created) => Effect.promise(() => fs.rm(created, { recursive: true })),
    );

    return testHubConfig({ libraryDirectory: folder });
  }),
);

const everyProject = Effect.succeed("all" as const);

const asOwner = Layer.succeed(CurrentCaller)({
  _tag: "Owner",
  owner,
  role: "admin",
  projects: everyProject,
  history: everyProject,
  write: Effect.void,
});

export const asAgent = Effect.provideService(CurrentCaller, {
  _tag: "Grant",
  id: agent,
  access: "edit",
  owner,
  role: "admin",
  projects: everyProject,
  history: everyProject,
  settings: Effect.void,
  fleetActions: Effect.void,
  containers: Effect.void,
  containerControl: Effect.void,
  containerCleanup: Effect.void,
  skillsEdit: Effect.void,
});

export const limitedTo = (project: string) =>
  Effect.provideService(CurrentCaller, {
    _tag: "Grant",
    id: agent,
    access: "read",
    owner,
    role: "admin",
    projects: Effect.succeed([project] as const),
    history: Effect.succeed([project] as const),
    settings: Effect.void,
    fleetActions: Effect.void,
    containers: Effect.void,
    containerControl: Effect.void,
    containerCleanup: Effect.void,
    skillsEdit: Effect.void,
  });

export const upgradedLibrary = <E>(earlier: Effect.Effect<void, E, SqlClient.SqlClient>) =>
  Layer.mergeAll(
    AuditLog.layer,
    LibrarySettingsStore.layer,
    asOwner,
    folderStorage.pipe(Layer.provideMerge(libraryDirectory)),
    Layer.mock(ProjectStore, { available: Effect.void, removing: new Map() }),
  ).pipe(
    Layer.provideMerge(
      upgradedTestDatabase("0183_libraryTree", seed.pipe(Effect.andThen(earlier))),
    ),
  );

export const treeLibrary = upgradedLibrary(Effect.void);

const receiveAll = Effect.fnUntraced(function* (
  started: Effect.Success<ReturnType<typeof saveToLibrary | typeof startItemSave>>,
  contents: Contents,
) {
  let reply: Effect.Success<ReturnType<typeof receiveFile>> = started;

  if (started._tag === "Uploading") {
    const token = started.address.slice(libraryUploadsPath.length + 1);

    for (const file of started.waiting) {
      const content = contents[file];
      assert(content !== undefined);
      reply = yield* receiveFile(
        { token, path: file, offset: 0 },
        Stream.make(Buffer.from(content)),
      );
    }
  }

  assert(reply._tag === "Saved");

  return reply;
});

type FileDetails = Pick<SaveToLibrary["files"][number], "replaces" | "description">;

export const save = Effect.fnUntraced(function* (
  contents: Contents,
  {
    id = randomUUID(),
    details = {},
    ...options
  }: Partial<Omit<SaveToLibrary, "files">> & {
    readonly id?: string;
    readonly details?: Readonly<Record<string, FileDetails>>;
  } = {},
) {
  const [first, ...rest] = describe(contents).map((file) => ({ ...file, ...details[file.path] }));
  assert(first);

  const input = yield* Schema.decodeEffect(SaveToLibrary)({
    save: id,
    files: [first, ...rest],
    ...options,
  });

  const saved = yield* receiveAll(yield* saveToLibrary(input), contents);
  assert("files" in saved);

  return saved;
});

export const saveItem = Effect.fnUntraced(function* (
  contents: Contents,
  to: LibrarySave["to"],
  id: string = randomUUID(),
) {
  const input = yield* Schema.decodeEffect(LibrarySave)({
    save: id,
    to,
    files: describe(contents),
  });

  const saved = yield* receiveAll(yield* startItemSave(input), contents);
  assert("item" in saved);

  return saved;
});

export const organize = (...steps: readonly [OrganizeStep, ...OrganizeStep[]]) =>
  Effect.suspend(() => organizeLibrary({ change: randomUUID(), steps, agreed: true }));

export const undo = (change: string, options: Partial<UndoInLibrary> = {}) =>
  Effect.suspend(() => undoInLibrary({ change: randomUUID(), undo: change, ...options }));

export const refusalOf = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => {
      assert(error instanceof LibraryRefused);

      return error.reason;
    }),
  );

export const newFolder = Effect.fnUntraced(function* (
  name: string,
  options: Partial<Extract<OrganizeStep, { _tag: "CreateFolder" }>> = {},
) {
  const id = randomUUID();
  yield* organize({ _tag: "CreateFolder", id, name, in: null, ...options });

  return id;
});

export const readTree = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const rows = yield* sql`with recursive tree as (
      select id,is_folder,coalesce(name,'Project') as path from library_items
        where parent_id is null and archived_at is null and trashed_at is null and not released
      union all
      select i.id,i.is_folder,t.path||'/'||i.name from library_items i join tree t on i.parent_id=t.id
        where i.archived_at is null and i.trashed_at is null and not i.released
    )
    select path||case when is_folder then '/' else '' end||coalesce(' v'||(
        select max(number) from library_versions where item_id=tree.id and trashed_at is null
          and not released),'') as line
    from tree order by path collate "C"`;

  return rows.map(({ line }) => String(line));
});

export const readList = Effect.fnUntraced(function* (folder: string, version?: number) {
  const sql = yield* SqlClient.SqlClient;

  const rows = yield* sql`select f.path||case when v.id is null then ' gone'
        else ' '||coalesce(v.body,'') end as line
    from library_versions s join library_folder_files f on f.version_id=s.id
      left join library_versions v on v.id=f.file_version_id
    where s.item_id=${folder} and s.number=coalesce(${version ?? null}::integer,
      (select max(number) from library_versions where item_id=${folder}))
    order by f.position`;

  return rows.map(({ line }) => String(line));
});
