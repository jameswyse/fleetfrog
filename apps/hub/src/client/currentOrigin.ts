import { Effect, Option } from "effect";
import { HttpServerRequest } from "effect/http";

import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { requestOrigin } from "../http/requestOrigin.ts";

export const currentOrigin = Effect.serviceOption(HttpServerRequest.HttpServerRequest).pipe(
  Effect.map(Option.flatMap(requestOrigin)),
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.fail(new Denied()),
      onSome: (origin) => Effect.succeed(origin),
    }),
  ),
);
