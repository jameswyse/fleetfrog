import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { Effect, FileSystem, Layer, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { HubServices } from "../hubServices.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { FleetFeed } from "./fleetFeed.ts";

test(
  "an open dashboard hears of a newer release when the check finds it, and never of an older one",
  liveEffect(() =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dataDirectory = yield* fs.makeTempDirectoryScoped();
      const website = Promise.withResolvers<Response>();

      yield* fs.writeFileString(
        path.join(dataDirectory, "release-check.json"),
        JSON.stringify({ checkedAt: "2026-01-01T00:00:00.000Z", latest: "0.0.1" }),
      );

      const services = HubServices.pipe(
        Layer.provide([
          testHubConfig({ dataDirectory, demo: true, checkForReleases: true }),
          Layer.succeed(FetchHttpClient.Fetch, (url) =>
            url instanceof URL && url.hostname === "api.github.com"
              ? Promise.resolve(new Response(null, { status: 404 }))
              : website.promise,
          ),
        ]),
      );

      const versions = yield* Effect.gen(function* () {
        const feed = yield* FleetFeed;

        return yield* feed.changesFor("admin", "full").pipe(
          Stream.map(({ newerVersion }) => newerVersion),
          Stream.debounce("300 millis"),
          Stream.tap(() =>
            Effect.sync(() => website.resolve(Response.json({ version: "999.0.0" }))),
          ),
          Stream.takeUntil((version) => version !== null),
          Stream.runCollect,
        );
      }).pipe(Effect.provide(services));

      assert.equal(versions.at(0), null);
      assert.equal(versions.at(-1), "999.0.0");
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  ),
);
