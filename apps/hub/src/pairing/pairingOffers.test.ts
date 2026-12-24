import { Duration, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { assert, describe, test } from "ubqtest";

import { pairingCodeLifetimeMinutes } from "@fleetfrog/protocol/pairing/pairingString";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { testHubConfig } from "../testHubConfig.ts";
import { AgentCertificate } from "./agentCertificate.ts";
import { PairingOffers } from "./pairingOffers.ts";

const TestOffers = PairingOffers.layer.pipe(
  Layer.provide([
    testHubConfig(),
    Layer.succeed(AgentCertificate)({
      tls: { certificatePem: "unused", privateKeyPem: "unused", fingerprint: "AB:CD" },
    }),
  ]),
);

describe("PairingOffers", () => {
  test(
    "accepts a code once",
    testEffect(() =>
      Effect.gen(function* () {
        const offers = yield* PairingOffers;

        const { code, certificateFingerprint } = yield* offers.create({
          kind: "NewMachine",
          createdBy: null,
          settings: { purpose: null, features: { repositories: true, sessions: true } },
        });

        assert.equal(certificateFingerprint, "AB:CD");
        yield* offers.redeem(code);
        assert.equal((yield* offers.redeem(code).pipe(Effect.flip))._tag, "InvalidPairingCode");
      }).pipe(Effect.provide(TestOffers)),
    ),
  );

  test(
    "rejects a code after it expires",
    testEffect(() =>
      Effect.gen(function* () {
        const offers = yield* PairingOffers;

        const { code } = yield* offers.create({
          kind: "NewMachine",
          createdBy: null,
          settings: { purpose: null, features: { repositories: true, sessions: true } },
        });

        yield* TestClock.adjust(Duration.minutes(pairingCodeLifetimeMinutes + 1));
        assert.equal((yield* offers.redeem(code).pipe(Effect.flip))._tag, "InvalidPairingCode");
      }).pipe(Effect.provide(TestOffers)),
    ),
  );

  test(
    "rejects codes it never issued",
    testEffect(() =>
      Effect.gen(function* () {
        const offers = yield* PairingOffers;

        assert.equal(
          (yield* offers.redeem("guessed").pipe(Effect.flip))._tag,
          "InvalidPairingCode",
        );
      }).pipe(Effect.provide(TestOffers)),
    ),
  );
});
