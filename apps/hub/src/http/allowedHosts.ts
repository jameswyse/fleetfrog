import { isIP } from "node:net";

import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { HubConfig } from "../hubConfig.ts";
import { requestOrigin } from "./requestOrigin.ts";

function isOwnAddress(hostname: string) {
  return hostname === "localhost" || isIP(hostname.replaceAll(/^\[|\]$/gu, "")) !== 0;
}

const refused = HttpServerResponse.text(
  "This hub doesn't answer to that name. Use one listed in its FLEETFROG_ALLOWED_HOSTS setting, or its IP address.",
  { status: 421 },
);

export const AllowedHosts = Layer.unwrap(
  HubConfig.useSync(({ allowedHosts }) =>
    allowedHosts === null
      ? Layer.empty
      : HttpRouter.middleware(
          (httpEffect) =>
            Effect.gen(function* () {
              const allowed = requestOrigin(yield* HttpServerRequest.HttpServerRequest).pipe(
                Option.map((origin) => new URL(origin).hostname),
                Option.exists(
                  (hostname) => isOwnAddress(hostname) || allowedHosts.includes(hostname),
                ),
              );

              return allowed ? yield* httpEffect : refused;
            }),
          { global: true },
        ),
  ),
);
