import { randomUUID } from "node:crypto";

import { Duration, Effect, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { assert, describe, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { pairingCodeLifetimeMinutes } from "@fleetfrog/protocol/pairing/pairingString";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { tokenChallenge } from "../client/oauth/cliMachine.ts";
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

  const newMachine = {
    kind: "NewMachine",
    createdBy: null,
    settings: { purpose: null, features: { repositories: true, sessions: true } },
    machineId: MachineId.make(randomUUID()),
  } as const;

  const verifier = "v".repeat(43);
  const challenge = tokenChallenge(verifier);

  test(
    "an approval gives one pairing code, only to whoever holds its verifier",
    testEffect(() =>
      Effect.gen(function* () {
        const offers = yield* PairingOffers;
        const code = Redacted.value((yield* offers.approve(newMachine, challenge)).code);

        const refusal = (exchange: { code: string; verifier: string }) =>
          offers.exchange(exchange).pipe(
            Effect.flip,
            Effect.map(({ _tag }) => _tag),
          );

        assert.equal(yield* refusal({ code, verifier: "w".repeat(43) }), "InvalidPairingCode");
        assert.equal(yield* refusal({ code: "c".repeat(43), verifier }), "InvalidPairingCode");
        assert.equal((yield* offers.redeem(code).pipe(Effect.flip))._tag, "InvalidPairingCode");

        const offer = yield* offers.exchange({ code, verifier });
        assert.equal(yield* refusal({ code, verifier }), "InvalidPairingCode");
        assert.deepEqual(yield* offers.redeem(offer.code), newMachine);
      }).pipe(Effect.provide(TestOffers)),
    ),
  );

  test(
    "a request can't be approved twice, even after its machine has paired",
    testEffect(() =>
      Effect.gen(function* () {
        const offers = yield* PairingOffers;
        const again = offers.approve(newMachine, challenge).pipe(Effect.flip);
        const code = Redacted.value((yield* offers.approve(newMachine, challenge)).code);

        assert.equal((yield* again)._tag, "MachineAlreadyApproved");
        yield* offers.exchange({ code, verifier });
        assert.equal((yield* again)._tag, "MachineAlreadyApproved");
      }).pipe(Effect.provide(TestOffers)),
    ),
  );

  test(
    "an approval that the machine doesn't use within a minute is refused",
    testEffect(() =>
      Effect.gen(function* () {
        const offers = yield* PairingOffers;
        const code = Redacted.value((yield* offers.approve(newMachine, challenge)).code);

        yield* TestClock.adjust(Duration.seconds(61));
        assert.equal(
          (yield* offers.exchange({ code, verifier }).pipe(Effect.flip))._tag,
          "InvalidPairingCode",
        );
      }).pipe(Effect.provide(TestOffers)),
    ),
  );
});
