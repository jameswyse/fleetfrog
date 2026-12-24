import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { DateTime, Effect, FileSystem, Layer } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { HubServices } from "../hubServices.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { FleetFeed } from "./fleetFeed.ts";

for (const { latest, shown } of [
  { latest: "999.0.0", shown: "999.0.0" },
  { latest: "0.0.1", shown: null },
]) {
  test(
    `a hub that knows of release ${latest} reports ${shown ?? "nothing newer"}`,
    liveEffect(() =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dataDirectory = yield* fs.makeTempDirectoryScoped();
        const checkedAt = DateTime.formatIso(yield* DateTime.now);

        yield* fs.writeFileString(
          path.join(dataDirectory, "release-check.json"),
          JSON.stringify({ checkedAt, latest }),
        );

        const { newerVersion } = yield* FleetFeed.use(({ current }) => current).pipe(
          Effect.provide(
            HubServices.pipe(
              Layer.provide(testHubConfig({ dataDirectory, demo: true, checkForReleases: true })),
            ),
          ),
        );

        assert.equal(newerVersion, shown);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
    ),
  );
}
