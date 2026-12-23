import { Config, Effect, Option } from "effect";

import { explain } from "../invalidHubSetup.ts";

export const databaseUrl = (variable: string) =>
  Config.Redacted(variable).pipe(
    Config.option,
    Effect.flatMap(
      Option.match({
        onNone: explain(`FleetFrog keeps its data in PostgreSQL, but ${variable} isn't set.
If this hub ran version 0.x until now, its image updated itself to a version that can't read the old data. Nothing was changed. Set the image to ghcr.io/jameswyse/fleetfrog-hub:0.11 to keep using it.
To install this version, follow https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md`),
        onSome: Effect.succeed,
      }),
    ),
  );

export const databaseLogin = Effect.gen(function* () {
  const url = yield* databaseUrl("FLEETFROG_DATABASE_URL");
  const password = yield* Config.Redacted("FLEETFROG_DATABASE_PASSWORD").pipe(Config.option);

  return { url, password: Option.getOrUndefined(password) };
});
