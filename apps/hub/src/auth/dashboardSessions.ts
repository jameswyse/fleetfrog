import { createHash, randomBytes } from "node:crypto";

import { Context, DateTime, Deferred, Duration, Effect, Layer, Option, Schema } from "effect";
import { Cookies, Headers } from "effect/http";
import { SqlClient } from "effect/sql";

import { NotSignedIn } from "@fleetfrog/protocol/dashboard/rpcs";
import { isSignInOn, Role, UserId } from "@fleetfrog/protocol/domain/user";

import { diagnostic } from "../hubTracing.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { UserStore } from "./userStore.ts";

import type { Viewer } from "@fleetfrog/protocol/dashboard/rpcs";

import type { StorageError } from "../persistence/storageFailure.ts";

const sessionCookie = "fleetfrog_session";
export const sessionCookieLifetime = Duration.days(400);
const sessionLifetime = Duration.days(30);

function hashSessionToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ user_id: UserId, role: Role, expires_at: Schema.DateTimeUtcFromString }),
  ),
);

const decodeExpiries = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ expires_at: Schema.DateTimeUtcFromString })),
);

interface Connection {
  readonly sessionHash: string | null;
  readonly userId: UserId | null;
  readonly closed: Deferred.Deferred<void>;
}

export class DashboardSessions extends Context.Service<
  DashboardSessions,
  {
    readonly cookie: string;
    readonly viewer: (
      headers: Headers.Headers,
      intent?: "write",
    ) => Effect.Effect<Viewer, StorageError | NotSignedIn>;
    readonly optionalViewer: (
      headers: Headers.Headers,
    ) => Effect.Effect<Option.Option<Viewer>, StorageError>;
    readonly start: (userId: UserId) => Effect.Effect<string, StorageError>;
    readonly extend: (sessionHash: string) => Effect.Effect<void, StorageError>;
    readonly end: (sessionHash: string) => Effect.Effect<void, StorageError>;
    readonly endForUser: (
      userId: UserId,
      options?: { readonly except: string },
    ) => Effect.Effect<void, StorageError>;
    readonly endAll: Effect.Effect<void, StorageError>;
    readonly endOthers: (sessionHash: string) => Effect.Effect<void, StorageError>;
    readonly connect: <A, E, R>(
      viewer: Viewer,
      socket: Effect.Effect<A, E, R>,
    ) => Effect.Effect<void, E | StorageError, R>;
  }
>()("fleetfrog/DashboardSessions") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;
      const connections = new Set<Connection>();

      const expiry = DateTime.now.pipe(
        Effect.map((now) => DateTime.formatIso(DateTime.addDuration(now, sessionLifetime))),
      );

      const close = (matches: (connection: Connection) => boolean) =>
        Effect.suspend(() =>
          Effect.forEach(
            [...connections].filter(matches),
            (connection) => Deferred.succeed(connection.closed, undefined),
            { discard: true },
          ),
        );

      const untilExpired = (sessionHash: string) =>
        Effect.gen(function* () {
          const [session] =
            yield* sql`select expires_at from dashboard_sessions where token_hash = ${sessionHash}`.pipe(
              Effect.flatMap(decodeExpiries),
            );

          const now = yield* DateTime.now;

          if (session === undefined || DateTime.isLessThanOrEqualTo(session.expires_at, now)) {
            return true;
          }

          yield* Effect.sleep(DateTime.distance(now, session.expires_at));

          return false;
        }).pipe(Effect.repeat({ until: (expired) => expired }), Effect.asVoid);

      yield* sql`delete from dashboard_sessions where expires_at < ${DateTime.formatIso(yield* DateTime.now)}`;

      const resolveViewer: DashboardSessions["Service"]["viewer"] = Effect.fn(
        "DashboardSessions.viewer",
        diagnostic("renameStep"),
      )(function* (headers, intent) {
        if (!isSignInOn(yield* auth.methods)) {
          return { _tag: "Anyone" } as const;
        }

        const token = Headers.get(headers, "cookie").pipe(
          Option.flatMap((header) =>
            Option.fromUndefinedOr(Cookies.parseHeader(header)[sessionCookie]),
          ),
        );

        if (Option.isNone(token)) {
          return yield* new NotSignedIn();
        }

        const sessionHash = hashSessionToken(token.value);

        const [session] = yield* sql`
              select user_id, role, expires_at
              from users join dashboard_sessions on users.id = dashboard_sessions.user_id
              where token_hash = ${sessionHash}
              ${intent === "write" ? sql`for key share of users, dashboard_sessions` : sql``}
            `.pipe(Effect.flatMap(decodeRows));

        if (session === undefined || (yield* DateTime.isPast(session.expires_at))) {
          return yield* new NotSignedIn();
        }

        return {
          _tag: "SignedIn",
          userId: session.user_id,
          role: session.role,
          sessionHash,
        } as const;
      });

      return {
        cookie: sessionCookie,
        viewer: resolveViewer,
        optionalViewer: (headers) =>
          resolveViewer(headers).pipe(
            Effect.asSome,
            Effect.catchTag("NotSignedIn", () => Effect.succeedNone),
          ),
        start: Effect.fn("DashboardSessions.start")(function* (userId) {
          const token = randomBytes(32).toString("base64url");

          yield* sql`insert into dashboard_sessions ${sql.insert({
            token_hash: hashSessionToken(token),
            user_id: userId,
            created_at: DateTime.formatIso(yield* DateTime.now),
            expires_at: yield* expiry,
          })}`;
          yield* users.recordSignIn(userId);

          return token;
        }),
        extend: Effect.fn("DashboardSessions.extend")(
          (sessionHash) =>
            expiry.pipe(
              Effect.flatMap(
                (expiresAt) =>
                  sql`update dashboard_sessions set expires_at = ${expiresAt} where token_hash = ${sessionHash}`,
              ),
            ),
          Effect.asVoid,
        ),
        end: Effect.fn("DashboardSessions.end")(
          (sessionHash) =>
            sql`delete from dashboard_sessions where token_hash = ${sessionHash}`.pipe(
              Effect.andThen(close((connection) => connection.sessionHash === sessionHash)),
            ),
          Effect.uninterruptible,
        ),
        endForUser: Effect.fn("DashboardSessions.endForUser")((userId, options) =>
          sql`
            delete from dashboard_sessions
            where user_id = ${userId} and token_hash != ${options?.except ?? ""}
          `.pipe(
            Effect.andThen(
              sql.afterCommit(
                close(
                  (connection) =>
                    connection.userId === userId && connection.sessionHash !== options?.except,
                ),
              ),
            ),
          ),
        ),
        endAll: sql`delete from dashboard_sessions`.pipe(
          Effect.andThen(sql.afterCommit(close(() => true))),
        ),
        endOthers: Effect.fn("DashboardSessions.endOthers")((sessionHash) =>
          sql`delete from dashboard_sessions where token_hash != ${sessionHash}`.pipe(
            Effect.andThen(
              sql.afterCommit(close((connection) => connection.sessionHash !== sessionHash)),
            ),
          ),
        ),
        connect: Effect.fn("DashboardSessions.connect")(function* (viewer, socket) {
          const connection: Connection = {
            sessionHash: viewer._tag === "SignedIn" ? viewer.sessionHash : null,
            userId: viewer._tag === "SignedIn" ? viewer.userId : null,
            closed: yield* Deferred.make<void>(),
          };

          connections.add(connection);

          yield* Effect.raceAllFirst([
            Effect.asVoid(socket),
            Deferred.await(connection.closed),
            connection.sessionHash === null ? Effect.never : untilExpired(connection.sessionHash),
          ]).pipe(Effect.ensuring(Effect.sync(() => connections.delete(connection))));
        }),
      };
    }),
  );
}
