import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

import { httpStorage } from "../persistence/storageFailure.ts";
import { ProjectStore } from "../projects/projectStore.ts";

export const HealthRoute = HttpRouter.add(
  "GET",
  "/health",
  Effect.gen(function* () {
    yield* SqlClient.SqlClient.use((sql) => sql`select 1`);
    yield* ProjectStore.use((projects) => projects.available);

    return HttpServerResponse.text("The hub is ready.");
  }).pipe(
    Effect.catchTag("ProjectsUnavailable", () =>
      Effect.succeed(HttpServerResponse.text("The hub can't use its projects.", { status: 503 })),
    ),
    httpStorage,
  ),
);
