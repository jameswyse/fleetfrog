import { assert, test } from "ubqtest";

import { encodePairingString } from "./pairingString.ts";

test("an invite is encoded the way agents read it", () => {
  const encoded = encodePairingString({
    agentUrl: "wss://192.168.1.10:7421",
    code: "c0de",
    certificateFingerprint: "AB:CD:EF",
  });

  assert.equal(
    encoded,
    "ffp1_eyJhZ2VudFVybCI6IndzczovLzE5Mi4xNjguMS4xMDo3NDIxIiwiY29kZSI6ImMwZGUiLCJjZXJ0aWZpY2F0ZUZpbmdlcnByaW50IjoiQUI6Q0Q6RUYifQ",
  );
});

test("an invite can also carry the fingerprint of the hub's ML-DSA-65 certificate", () => {
  const encoded = encodePairingString({
    agentUrl: "wss://192.168.1.10:7421",
    code: "c0de",
    certificateFingerprint: "AB:CD:EF",
    postQuantumFingerprint: "12:34:56",
  });

  assert.equal(
    Buffer.from(encoded.slice("ffp1_".length), "base64url").toString(),
    '{"agentUrl":"wss://192.168.1.10:7421","code":"c0de","certificateFingerprint":"AB:CD:EF","postQuantumFingerprint":"12:34:56"}',
  );
});
