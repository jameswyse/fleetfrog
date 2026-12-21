import { Context, Effect, Layer, Option, Schema, Stream, Struct, SubscriptionRef } from "effect";
import { SqlClient, SqlError } from "effect/sql";

import { defaultPollingSettings, PollingSettings } from "@fleetfrog/protocol/domain/polling";
import { AuthSettings, defaultAuthSettings, isSignInOn } from "@fleetfrog/protocol/domain/user";

import { HubConfig } from "../hubConfig.ts";
import { JsonColumn } from "../persistence/database.ts";

import type { AuthSettingsView, SignInSwitches } from "@fleetfrog/protocol/domain/user";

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
    readonly current: Effect.Effect<AuthSettings>;
    readonly methods: Effect.Effect<SignInSwitches>;
    readonly overridden: boolean;
    readonly requiresSignIn: Effect.Effect<boolean>;
    readonly claimPrivateProjects: Effect.Effect<boolean>;
    readonly modifyEffect: <A, R, E = never>(
      change: (current: AuthSettings) => Effect.Effect<readonly [A, AuthSettings], E, R>,
    ) => Effect.Effect<A, E, R>;
    readonly modify: <A>(
      change: (current: AuthSettings) => readonly [A, AuthSettings],
    ) => Effect.Effect<A>;
    readonly update: (change: (current: AuthSettings) => AuthSettings) => Effect.Effect<void>;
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
        Effect.orDie,
      );

      const settings = yield* SubscriptionRef.make(yield* current);

      const installations = sql`select storage from project_installation`.pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ storage: Schema.String }))),
        ),
        Effect.orDie,
      );

      const [installation] = yield* installations;
      const enabled = isSignInOn(yield* SubscriptionRef.get(settings));
      const requiresSignIn = installations.pipe(Effect.map((rows) => rows.length > 0));

      if (installation !== undefined && (authModeOverride !== null || !enabled)) {
        return yield* Effect.die(
          new Error("Enable sign-in before starting Projects. Remove FLEETFROG_AUTH_MODE."),
        );
      }

      if (installation !== undefined && installation.storage !== projects) {
        return yield* Effect.die(new Error("This hub already uses a different Projects store."));
      }

      const claimPrivateProjects = sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`lock table settings in share mode`;

            if (!isSignInOn(yield* current)) {
              return false;
            }

            yield* sql`insert into project_installation (id,storage) values (1,${projects}) on conflict do nothing`;

            return true;
          }),
        )
        .pipe(Effect.orDie);

      const save = (auth: AuthSettings) =>
        sql`insert into settings ${sql.insert({
          id: 1,
          polling_json: encodePolling(defaultPollingSettings),
          auth_json: encodeAuth(auth),
        })} on conflict (id) do update set auth_json = excluded.auth_json`.pipe(Effect.orDie);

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
          }).pipe(sql.withTransaction, Effect.catchIf(SqlError.isSqlError, Effect.die)),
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
        claimPrivateProjects,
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
