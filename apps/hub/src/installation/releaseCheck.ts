import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Ref,
  Schedule,
  Schema,
  SubscriptionRef,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { SqlClient, SqlSchema } from "effect/sql";

import { UpdateCheckFailed } from "@fleetfrog/protocol/dashboard/rpcs";
import { compareVersions } from "@fleetfrog/protocol/domain/agentUpdate";

import { hubVersion } from "../hubBuild.ts";
import { HubConfig } from "../hubConfig.ts";
import { diagnostic } from "../hubTracing.ts";

const latestReleaseUrl = "https://fleetfrog.dev/api/releases/latest";
const interval = Duration.hours(24);

const Release = Schema.Struct({
  version: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+$/u)),
});

const LastCheck = Schema.fromJsonString(
  Schema.Struct({
    checkedAt: Schema.DateTimeUtcFromString,
    latest: Schema.NullOr(Schema.String),
    countedAt: Schema.optionalKey(Schema.DateTimeUtcFromString),
  }),
);

function hubAge(installedAt: DateTime.Utc, now: DateTime.Utc) {
  const age = DateTime.distance(installedAt, now);

  if (Duration.isLessThan(age, Duration.days(7))) {
    return "first-week";
  }

  return Duration.isLessThan(age, Duration.days(30)) ? "first-month" : "older";
}

function isFirstIn(part: "week" | "month", previous: DateTime.Utc | undefined, now: DateTime.Utc) {
  return (
    previous === undefined ||
    DateTime.isLessThan(previous, DateTime.startOf(now, part, { weekStartsOn: 1 }))
  );
}

export const newerThanHub = (version: string | null) =>
  version !== null && compareVersions(version, hubVersion) > 0 ? version : null;

const askWith = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(
    request.pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.setHeader("user-agent", "FleetFrog"),
    ),
  ).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Release)),
    Effect.map(({ version }) => version),
    Effect.timeout("10 seconds"),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.withSpan("ReleaseCheck.ask"),
  );

export class ReleaseCheck extends Context.Service<
  ReleaseCheck,
  {
    readonly latest: SubscriptionRef.SubscriptionRef<string | null>;
    readonly checkNow: Effect.Effect<{ readonly newerVersion: string | null }, UpdateCheckFailed>;
  }
>()("fleetfrog/ReleaseCheck") {
  static readonly layerWithoutClient = Layer.effect(this)(
    Effect.gen(function* () {
      const { dataDirectory, checkForReleases } = yield* HubConfig;
      const client = yield* HttpClient.HttpClient;
      const latest = yield* SubscriptionRef.make<string | null>(null);

      const checkNow = askWith(HttpClientRequest.get(latestReleaseUrl)).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.tap((version) => SubscriptionRef.set(latest, version)),
        Effect.map((version) => ({ newerVersion: newerThanHub(version) })),
        Effect.tapError((error) => Effect.logDebug("Couldn't check for a new release.", error)),
        Effect.mapError(() => new UpdateCheckFailed()),
      );

      if (!checkForReleases) {
        return { latest, checkNow };
      }

      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const file = path.join(dataDirectory, "release-check.json");

      const last = yield* fs
        .readFileString(file)
        .pipe(
          Effect.flatMap(Schema.decodeEffect(LastCheck)),
          Effect.option,
          Effect.map(Option.getOrUndefined),
        );

      yield* SubscriptionRef.set(latest, last?.latest ?? null);
      const lastCounted = yield* Ref.make(last?.countedAt);

      const { at: installedAt } = yield* SqlSchema.findOne({
        Request: Schema.Void,
        Result: Schema.Struct({ at: Schema.DateTimeUtcFromDate }),
        execute: () => sql`select min(created_at) as at from effect_sql_migrations`,
      })(undefined);

      const check = Effect.gen(function* () {
        const checkedAt = yield* DateTime.now;

        const save = Effect.gen(function* () {
          const countedAt = yield* Ref.get(lastCounted);

          const checked = yield* Schema.encodeEffect(LastCheck)({
            checkedAt,
            latest: yield* SubscriptionRef.get(latest),
            ...(countedAt && { countedAt }),
          });

          yield* fs.writeFileString(file, checked);
        });

        yield* save;
        const countedAt = yield* Ref.get(lastCounted);

        const version = yield* HttpClientRequest.post(latestReleaseUrl).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            version: hubVersion,
            age: hubAge(installedAt, checkedAt),
            firstThisWeek: isFirstIn("week", countedAt, checkedAt),
            firstThisMonth: isFirstIn("month", countedAt, checkedAt),
          }),
          askWith,
        );

        yield* SubscriptionRef.set(latest, version);
        yield* Ref.set(lastCounted, checkedAt);
        yield* save;
      }).pipe(
        Effect.withSpan("ReleaseCheck.check", diagnostic("job")),
        Effect.catchTag("PlatformError", (error) =>
          Effect.logWarning("Couldn't save the release check.", error),
        ),
        Effect.catch((error) => Effect.logDebug("Couldn't check for a new release.", error)),
      );

      const sinceLast =
        last === undefined ? interval : DateTime.distance(last.checkedAt, yield* DateTime.now);

      yield* check.pipe(
        Effect.repeat(Schedule.spaced(interval)),
        Effect.delay(
          Duration.clamp(Duration.subtract(interval, sinceLast), {
            minimum: Duration.zero,
            maximum: interval,
          }),
        ),
        Effect.forkScoped,
      );

      return { latest, checkNow };
    }),
  ).pipe(Layer.provide(NodeFileSystem.layer));

  static readonly layer = this.layerWithoutClient.pipe(Layer.provide(FetchHttpClient.layer));
}
