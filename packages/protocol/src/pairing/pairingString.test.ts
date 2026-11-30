import { Option } from "effect";
import { assert, describe, test } from "ubqtest";

import { decodePairingString, encodePairingString } from "./pairingString.ts";

import type { PairingInvite } from "./pairingString.ts";

const invite: PairingInvite = {
  agentUrl: "wss://192.168.1.10:7421",
  code: "c0de",
  certificateFingerprint: "AB:CD:EF",
};

describe("pairing strings", () => {
  test("round-trips an invite through a single copyable token", () => {
    const encoded = encodePairingString(invite);

    assert.match(encoded, /^ffp1_[\w-]+$/);
    assert.deepEqual(decodePairingString(`  ${encoded}\n`), Option.some(invite));
  });

  test("rejects strings without the version prefix or with a damaged payload", () => {
    const encoded = encodePairingString(invite);

    assert.deepEqual(decodePairingString(encoded.slice("ffp1_".length)), Option.none());
    assert.deepEqual(decodePairingString(encoded.slice(0, -4)), Option.none());
  });
});
