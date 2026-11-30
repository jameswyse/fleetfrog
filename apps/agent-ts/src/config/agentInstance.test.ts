import { assert, describe, test } from "ubqtest";

import { isValidInstanceName } from "./agentInstance.ts";

describe("isValidInstanceName", () => {
  test("accepts only names safe in paths and service names", () => {
    assert.deepEqual(["dev", "dev-2"].map(isValidInstanceName), [true, true]);
    assert.deepEqual(["", "Dev", "dev-", "dev--2", "../dev", "dev.2"].map(isValidInstanceName), [
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});
