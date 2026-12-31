import { Array as Arr, DateTime, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Actor } from "@fleetfrog/protocol/domain/activity";
import { HubEvent, OwnerDetail } from "@fleetfrog/protocol/domain/hubEvent";

import { JsonColumn } from "../persistence/database.ts";
import { demoClientName } from "./demoClient.ts";
import { demoLibraryItems, libraryItemName } from "./demoLibrary.ts";
import { demoProjectGroups } from "./demoProjectData.ts";
import { DemoVisitor } from "./demoVisitor.ts";

const Entry = Schema.Struct({
  event_json: JsonColumn(HubEvent),
  actor_json: JsonColumn(Actor),
  detail_json: Schema.NullOr(JsonColumn(OwnerDetail)),
});

const encodeEntry = Schema.encodeSync(Entry);

interface PastEntry {
  readonly hoursAgo: number;
  readonly event: HubEvent;
  readonly detail: OwnerDetail | null;
}

const viaClient = demoClientName;

const projects = demoProjectGroups
  .flatMap((group) => group.projects)
  .flatMap(({ name }, index): ReadonlyArray<PastEntry> => {
    const hoursAgo = 24 * (40 - index * 3);

    return [
      { hoursAgo, event: { _tag: "ProjectCreated" }, detail: { name } },
      {
        hoursAgo: hoursAgo - 0.1,
        event: { _tag: "ProjectChanged" },
        detail: { name, change: "RepositoryLinked" },
      },
    ];
  });

const library = demoLibraryItems
  .map((item) => ({ ...item, title: libraryItemName(item) }))
  .flatMap(({ title: name, versions, trashedHoursAgo, archived }): ReadonlyArray<PastEntry> => [
    ...versions.map(({ hoursAgo }, index) => ({
      hoursAgo,
      event: { _tag: "LibraryVersionSaved" as const },
      detail: { name, version: index + 1, viaClient },
    })),
    ...(trashedHoursAgo === undefined
      ? []
      : [
          {
            hoursAgo: trashedHoursAgo,
            event: { _tag: "LibraryTrashed" as const },
            detail: { name },
          },
        ]),
    ...(archived === undefined
      ? []
      : [
          {
            hoursAgo: archived.hoursAgo,
            event: { _tag: "LibraryArchived" as const },
            detail: { name, viaClient },
          },
        ]),
  ]);

const entries: Arr.NonEmptyReadonlyArray<PastEntry> = [
  {
    hoursAgo: 24 * 21,
    event: { _tag: "ClientConnected", through: "SignIn" },
    detail: { name: viaClient },
  },
  {
    hoursAgo: 24 * 20.9,
    event: { _tag: "ClientChanged" },
    detail: { name: viaClient, sessionAccess: true },
  },
  ...projects,
  ...library,
  { hoursAgo: 5, event: { _tag: "PollingChanged", patch: { githubSeconds: 600 } }, detail: null },
  {
    hoursAgo: 1.8,
    event: { _tag: "ProjectChanged" },
    detail: { name: "Lilypad", change: "ProblemReported", viaClient },
  },
];

export const seedAuditLog = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { userId, name } = yield* DemoVisitor;
  const now = yield* DateTime.now;

  yield* sql`delete from hub_events where owner=${userId}`;
  yield* sql`insert into hub_events ${sql.insert(
    Arr.map(entries, ({ hoursAgo, event, detail }) => ({
      at: DateTime.formatIso(DateTime.subtract(now, { minutes: Math.round(hoursAgo * 60) })),
      owner: detail === null ? null : userId,
      ...encodeEntry({
        event_json: event,
        actor_json: {
          userId,
          name,
          ...(detail?.viaClient !== undefined && { viaClient: true as const }),
        },
        detail_json: detail,
      }),
    })),
  )}`;
});
