import { Config, Effect, Redacted } from "effect";

import { Configuration } from "@fleetfrog/client-tools/clientFailure";
import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";

export const hubConnection = Effect.gen(function* () {
  const url = yield* Config.URL("FLEETFROG_HUB_URL");
  const token = yield* Config.Redacted("FLEETFROG_PROJECTS_TOKEN");

  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.href !== `${url.origin}/` ||
    !Redacted.value(token).trim()
  ) {
    return yield* new Configuration();
  }

  const headers = { authorization: "Bearer " + Redacted.value(token) };
  const client = yield* makeClient({ url: url.origin, response: "complete", headers });

  return { client, origin: url.origin, headers };
}).pipe(Effect.catchTag("ConfigError", () => new Configuration()));
