import { Effect, Schema } from "effect";

import { Person } from "@fleetfrog/protocol/domain/activity";
import {
  ActivityKind,
  eventsOfKinds,
  HubEvent,
  OwnerDetail,
} from "@fleetfrog/protocol/domain/hubEvent";

import { JsonColumn } from "../persistence/database.ts";

import type { SqlClient } from "effect/sql";

const decodeEntries = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      event: JsonColumn(HubEvent),
      by: Schema.NullOr(JsonColumn(Person)),
      detail: Schema.NullOr(JsonColumn(OwnerDetail)),
    }),
  ),
);

export const recordedEntries = (
  sql: SqlClient.SqlClient,
  kinds: ReadonlyArray<ActivityKind> = ActivityKind.literals,
) =>
  sql`select event_json as event,actor_json as by,detail_json as detail
    from hub_events where event in ${sql.in(eventsOfKinds(kinds))} order by id`.pipe(
    Effect.flatMap(decodeEntries),
  );

export const recordedEvents = (...parameters: Parameters<typeof recordedEntries>) =>
  recordedEntries(...parameters).pipe(
    Effect.map((entries) => entries.map(({ event }) => event._tag)),
  );
