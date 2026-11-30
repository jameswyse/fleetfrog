import { assert, test } from "ubqtest";

import { signInFailureMessage } from "./signInFailures.ts";

test("explains a failure the hub sends", () => {
  assert.equal(
    signInFailureMessage("Expired"),
    "That sign-in took too long or was already used. Try again.",
  );
});

for (const failure of [
  undefined,
  "",
  "Your password was reset. Use temp123.",
  "toString",
  "__proto__",
]) {
  test(`says nothing for ${JSON.stringify(failure)}`, () => {
    assert.equal(signInFailureMessage(failure), null);
  });
}
