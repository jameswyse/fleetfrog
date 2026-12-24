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
  Schedule,
  Schema,
  SubscriptionRef,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { HubConfig } from "../hubConfig.ts";

const latestReleaseUrl = "https://api.github.com/repos/jameswyse/fleetfrog/releases/latest";
const interval = Duration.hours(24);

const Release = Schema.Struct({
  tag_name: Schema.TemplateLiteralParser([
    "v",
    Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+$/u)),
  ]),
});

const LastCheck = Schema.fromJsonString(
  Schema.Struct({
    checkedAt: Schema.DateTimeUtcFromString,
    latest: Schema.NullOr(Schema.String),
  }),
);

const fetchLatest = HttpClient.execute(
  HttpClientRequest.get(latestReleaseUrl).pipe(
    HttpClientRequest.acceptJson,
    HttpClientRequest.setHeader("user-agent", "FleetFrog"),
  ),
).pipe(
  Effect.flatMap(HttpClientResponse.filterStatusOk),
  Effect.flatMap(HttpClientResponse.schemaBodyJson(Release)),
  Effect.map(({ tag_name: [, version] }) => version),
  Effect.timeout("10 seconds"),
  Effect.provideService(HttpClient.TracerPropagationEnabled, false),
  Effect.withSpan("ReleaseCheck.fetchLatest"),
);

export class ReleaseCheck extends Context.Service<
  ReleaseCheck,
  { readonly latest: SubscriptionRef.SubscriptionRef<string | null> }
>()("fleetfrog/ReleaseCheck") {
  static readonly layerWithoutClient = Layer.effect(this)(
    Effect.gen(function* () {
      const { dataDirectory, checkForReleases } = yield* HubConfig;

      if (!checkForReleases) {
        return { latest: yield* SubscriptionRef.make<string | null>(null) };
      }

      const fs = yield* FileSystem.FileSystem;
      const file = path.join(dataDirectory, "release-check.json");

      const last = yield* fs
        .readFileString(file)
        .pipe(
          Effect.flatMap(Schema.decodeEffect(LastCheck)),
          Effect.option,
          Effect.map(Option.getOrNull),
        );

      const latest = yield* SubscriptionRef.make(last?.latest ?? null);

      const check = Effect.gen(function* () {
        const checkedAt = yield* DateTime.now;

        const save = (version: string | null) =>
          Schema.encodeEffect(LastCheck)({ checkedAt, latest: version }).pipe(
            Effect.flatMap((checked) => fs.writeFileString(file, checked)),
          );

        yield* save(yield* SubscriptionRef.get(latest));
        const version = yield* fetchLatest;
        yield* SubscriptionRef.set(latest, version);
        yield* save(version);
      }).pipe(
        Effect.catchTag("PlatformError", (error) =>
          Effect.logWarning("Couldn't save the release check.", error),
        ),
        Effect.catch((error) => Effect.logDebug("Couldn't check for a new release.", error)),
      );

      const sinceLast =
        last === null ? interval : DateTime.distance(last.checkedAt, yield* DateTime.now);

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

      return { latest };
    }),
  ).pipe(Layer.provide(NodeFileSystem.layer));

  static readonly layer = this.layerWithoutClient.pipe(Layer.provide(FetchHttpClient.layer));
}
