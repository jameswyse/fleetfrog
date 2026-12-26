import { Context, DateTime, Effect, Layer, PubSub, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Actor } from "@fleetfrog/protocol/domain/activity";
import { HubEvent, OwnerDetail } from "@fleetfrog/protocol/domain/hubEvent";
import { AuthSettings } from "@fleetfrog/protocol/domain/user";

import { isLinkedToProvider } from "../auth/isLinkedToProvider.ts";
import { diagnostic } from "../hubTracing.ts";
import { JsonColumn } from "../persistence/database.ts";

import type { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import type { Person } from "@fleetfrog/protocol/domain/activity";
import type { OwnerEvent, SharedEvent } from "@fleetfrog/protocol/domain/hubEvent";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { StorageError } from "../persistence/storageFailure.ts";

const encodeActor = Schema.encodeSync(JsonColumn(Actor));
const encodeEvent = Schema.encodeSync(JsonColumn(HubEvent));
const encodeDetail = Schema.encodeSync(JsonColumn(OwnerDetail));

const decodePeople = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      display_name: Schema.String,
      provider_name: Schema.NullOr(Schema.String),
      oidc_issuer: Schema.NullOr(Schema.String),
      auth_json: Schema.NullOr(JsonColumn(AuthSettings)),
    }),
  ),
);

export const decodeLabels = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ label: Schema.NullOr(Schema.String) })),
);

export const nameOf = (label: string | null) => (label === null ? {} : { name: label });

export const Requester = Schema.Struct({ grant: Schema.NullOr(Schema.String) });
export type Requester = typeof Requester.Type;

export function requesterOf(caller: CurrentCaller["Service"]): Requester {
  return { grant: caller._tag === "Grant" ? caller.id : null };
}

export class AuditLog extends Context.Service<
  AuditLog,
  {
    readonly changes: PubSub.PubSub<void>;
    readonly clientLabel: (
      owner: UserId,
      grant: string,
    ) => Effect.Effect<string | null, StorageError>;
    readonly person: (userId: UserId) => Effect.Effect<Person | null, StorageError>;
    readonly record: (
      event: SharedEvent,
      by: Actor,
      client?: string,
    ) => Effect.Effect<void, StorageError>;
    readonly recordForOwner: (entry: {
      readonly owner: UserId;
      readonly by: Requester | null;
      readonly event: OwnerEvent;
      readonly detail: Omit<OwnerDetail, "viaClient">;
    }) => Effect.Effect<void, StorageError>;
  }
>()("fleetfrog/AuditLog") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const changes = yield* PubSub.sliding<void>(1);

      const person = Effect.fn("AuditLog.person")(function* (userId: UserId) {
        const [found] = yield* sql`select u.display_name,u.provider_name,u.oidc_issuer,s.auth_json
          from users u left join settings s on s.id=1 where u.id=${userId}`.pipe(
          Effect.flatMap(decodePeople),
        );

        if (found === undefined) {
          return null;
        }

        const settings = found.auth_json;

        const followsProvider =
          settings?.provider === true && isLinkedToProvider(found.oidc_issuer, settings);

        const providerName = followsProvider ? found.provider_name : null;

        return { userId, name: providerName ?? found.display_name };
      });

      const insert = Effect.fnUntraced(function* (
        event: HubEvent,
        by: Actor,
        owned: { readonly owner: UserId; readonly detail: OwnerDetail } | null,
        client?: string,
      ) {
        yield* sql`insert into hub_events ${sql.insert({
          at: DateTime.formatIso(yield* DateTime.now),
          machine_id: "machineId" in event ? event.machineId : null,
          event_json: encodeEvent(event),
          actor_json: by === null ? null : encodeActor(by),
          client_label: client ?? null,
          owner: owned?.owner ?? null,
          detail_json: owned === null ? null : encodeDetail(owned.detail),
        })}`;
        yield* sql.afterCommit(PubSub.publish(changes, undefined));
      });

      const clientLabel = Effect.fnUntraced(function* (owner: UserId, grant: string) {
        const [client] =
          yield* sql`select label from project_grants where owner=${owner} and id=${grant}`.pipe(
            Effect.flatMap(decodeLabels),
          );

        return client?.label ?? null;
      });

      return {
        changes,
        clientLabel,
        person,
        record: Effect.fn(
          "AuditLog.record",
          diagnostic("renameStep"),
        )(function* (event, by, client) {
          if (client === undefined || !by || !("userId" in by)) {
            return yield* insert(event, by, null);
          }

          const label = yield* clientLabel(by.userId, client);

          return yield* insert(event, { ...by, viaClient: true }, null, label ?? undefined);
        }),
        recordForOwner: Effect.fn("AuditLog.recordForOwner")(function* ({
          owner,
          by,
          event,
          detail,
        }) {
          const actor = by === null ? null : yield* person(owner);

          const grant = by?.grant ?? null;

          if (actor === null || grant === null) {
            return yield* insert(event, actor, { owner, detail });
          }

          const viaClient = yield* clientLabel(owner, grant);

          return yield* insert(
            event,
            { ...actor, viaClient: true },
            { owner, detail: viaClient === null ? detail : { ...detail, viaClient } },
          );
        }),
      };
    }),
  );
}
