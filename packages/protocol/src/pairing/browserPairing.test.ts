import { assert, test } from "ubqtest";

import { pairingCallback } from "./browserPairing.ts";

test("an answer goes to the requesting port on this computer, and says which hub gave it", () => {
  const request = { port: 80, state: "state&code=forged" };
  const approved = new URL(pairingCallback(request, "https://hub.example", { code: "a&b" }));

  assert.equal(approved.origin, "http://127.0.0.1");
  assert.equal(approved.pathname, "/fleetfrog/callback");
  assert.deepEqual(
    [...approved.searchParams],
    [
      ["code", "a&b"],
      ["state", "state&code=forged"],
      ["iss", "https://hub.example"],
    ],
  );

  const declined = new URL(
    pairingCallback({ ...request, port: 49_152 }, "https://hub.example", {
      error: "access_denied",
    }),
  );

  assert.equal(declined.origin, "http://127.0.0.1:49152");
  assert.equal(declined.searchParams.get("error"), "access_denied");
  assert(!declined.searchParams.has("code"));
});
