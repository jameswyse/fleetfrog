import { Context, Effect, Layer, Option, Schema, Stream, Struct, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { defaultPollingSettings, PollingSettings } from "@fleetfrog/protocol/domain/polling";
import { AuthSettings, defaultAuthSettings, isSignInOn } from "@fleetfrog/protocol/domain/user";

import { HubConfig } from "../hubConfig.ts";
import { InvalidHubSetup, JsonColumn } from "../persistence/database.ts";

import type { AuthSettingsView, SignInSwitches } from "@fleetfrog/protocol/domain/user";

import type { StorageError } from "../persistence/storageFailure.ts";

const AuthJson = JsonColumn(AuthSettings);
const encodeAuth = Schema.encodeSync(AuthJson);
const encodePolling = Schema.encodeSync(JsonColumn(PollingSettings));

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ auth_json: Schema.NullOr(AuthJson) })),
);

export class AuthSettingsStore extends Context.Service<
  AuthSettingsStore,
  {
    readonly settings: SubscriptionRef.SubscriptionRef<AuthSettings>;
    readonly current: Effect.Effect<AuthSettings, StorageError>;
    readonly methods: Effect.Effect<SignInSwitches, StorageError>;
    readonly overridden: boolean;
    readonly requiresSignIn: boolean;
    readonly modifyEffect: <A, R, E = never>(
      change: (current: AuthSettings) => Effect.Effect<readonly [A, AuthSettings], E, R>,
    ) => Effect.Effect<A, E | StorageError, R>;
    readonly modify: <A>(
      change: (current: AuthSettings) => readonly [A, AuthSettings],
    ) => Effect.Effect<A, StorageError>;
    readonly update: (
      change: (current: AuthSettings) => AuthSettings,
    ) => Effect.Effect<void, StorageError>;
    readonly watch: Stream.Stream<Omit<AuthSettingsView, "icon">>;
  }
>()("fleetfrog/AuthSettingsStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { authModeOverride, dashboardSocket, projects } = yield* HubConfig;

      const current = sql`select auth_json from settings where id = 1`.pipe(
        Effect.flatMap(decodeRows),
        Effect.map(([stored]) => stored?.auth_json ?? defaultAuthSettings),
      );

      const settings = yield* SubscriptionRef.make(yield* current);

      const [installation] = yield* sql`select storage from project_installation`.pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ storage: Schema.String }))),
        ),
      );

      const requiresSignIn = projects !== null || installation !== undefined;

      if (
        requiresSignIn &&
        (authModeOverride !== null || !isSignInOn(yield* SubscriptionRef.get(settings)))
      ) {
        return yield* new InvalidHubSetup({
          message: "Enable sign-in before starting Projects. Remove FLEETFROG_AUTH_MODE.",
        });
      }

      if (projects !== null) {
        if (installation === undefined) {
          yield* sql`insert into project_installation (id,storage) values (1,${projects})`;
        } else if (installation.storage !== projects) {
          return yield* new InvalidHubSetup({
            message: "This hub already uses a different Projects store.",
          });
        }
      }

      const save = (auth: AuthSettings) =>
        sql`insert into settings ${sql.insert({
          id: 1,
          polling_json: encodePolling(defaultPollingSettings),
          auth_json: encodeAuth(auth),
        })} on conflict (id) do update set auth_json = excluded.auth_json`;

      const modifyEffect = <A, R, E>(
        change: (current: AuthSettings) => Effect.Effect<readonly [A, AuthSettings], E, R>,
      ) =>
        SubscriptionRef.modifySomeEffect(settings, () =>
          Effect.gen(function* () {
            yield* sql`lock table settings, users in share row exclusive mode`;
            const latest = yield* current;
            const [result, next] = yield* change(latest);

            if (next === latest) {
              return [result, Option.none()] as const;
            }

            yield* save(next);

            return [result, Option.some(next)] as const;
          }).pipe(sql.withTransaction),
        ).pipe(Effect.uninterruptible, Effect.withSpan("AuthSettingsStore.modify"));

      const modify = <A>(change: (current: AuthSettings) => readonly [A, AuthSettings]) =>
        modifyEffect((latest) => Effect.succeed(change(latest)));

      return {
        modifyEffect,
        settings,
        current,
        methods: current.pipe(
          Effect.map(({ passwords, provider, tailscale }) =>
            authModeOverride === null
              ? { passwords, provider, tailscale }
              : { passwords: false, provider: false, tailscale: false },
          ),
        ),
        overridden: authModeOverride !== null,
        requiresSignIn,
        modify,
        update: Effect.fn("AuthSettingsStore.update")((change) =>
          modify((latest) => [undefined, change(latest)]),
        ),
        watch: SubscriptionRef.changes(settings).pipe(
          Stream.map(({ passwords, provider, tailscale, gravatar, oidc }) => ({
            passwords,
            provider,
            tailscale,
            tailscaleAvailable: dashboardSocket !== null,
            overridden: authModeOverride !== null,
            gravatar,
            oidc: oidc === null ? null : Struct.omit(oidc, ["clientSecret"]),
          })),
        ),
      };
    }),
  );
}
