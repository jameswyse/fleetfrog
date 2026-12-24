import { Config, Effect, Option } from "effect";

import { explain } from "../invalidHubSetup.ts";

export const databaseUrl = (variable: string) =>
  Config.Redacted(variable).pipe(
    Config.option,
    Effect.flatMap(
      Option.match({
        onNone: explain(`FleetFrog keeps its data in PostgreSQL, but ${variable} isn't set.
To install FleetFrog, follow https://github.com/jameswyse/fleetfrog/blob/main/docs/install.md`),
        onSome: Effect.succeed,
      }),
    ),
  );

export const databaseLogin = Effect.gen(function* () {
  const url = yield* databaseUrl("FLEETFROG_DATABASE_URL");
  const password = yield* Config.Redacted("FLEETFROG_DATABASE_PASSWORD").pipe(Config.option);

  return { url, password: Option.getOrUndefined(password) };
});
