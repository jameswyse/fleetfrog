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
