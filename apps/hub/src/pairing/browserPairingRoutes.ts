import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { PairingOffer } from "@fleetfrog/protocol/dashboard/rpcs";
import { browserPairingPath, PairingExchange } from "@fleetfrog/protocol/pairing/browserPairing";

import { PairingOffers } from "./pairingOffers.ts";

const headers = { "cache-control": "no-store" };
const refuse = (status: number) => Effect.succeed(HttpServerResponse.empty({ status, headers }));

const exchange = Effect.gen(function* () {
  const input = yield* HttpServerRequest.schemaBodyJson(PairingExchange);
  const offer = yield* PairingOffers.use((offers) => offers.exchange(input));

  return yield* HttpServerResponse.schemaJson(PairingOffer)(offer, { headers });
}).pipe(
  Effect.catchTags({
    SchemaError: () => refuse(400),
    HttpServerError: () => refuse(400),
    InvalidPairingCode: () => refuse(400),
    TailscaleServeUnavailable: () => refuse(503),
  }),
);

export const BrowserPairingRoutes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    browserPairingPath,
    Effect.succeed(HttpServerResponse.jsonUnsafe({ version: 1 }, { headers })),
  ),
  HttpRouter.add("POST", browserPairingPath, exchange),
);
