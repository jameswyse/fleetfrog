import { assert, describe, test } from "ubqtest";

import { redactCredentials } from "./redactCredentials.ts";

describe("redactCredentials", () => {
  test("removes the user name and password from a URL", () => {
    assert.equal(
      redactCredentials("fatal: unable to access 'https://user:token@github.com/x/y.git/'"),
      "fatal: unable to access 'https://github.com/x/y.git/'",
    );
  });

  test("leaves a URL without credentials alone", () => {
    assert.equal(
      redactCredentials("Cloning https://github.com/x/y.git"),
      "Cloning https://github.com/x/y.git",
    );
  });

  test("leaves an @ outside a URL alone", () => {
    assert.equal(redactCredentials("git@github.com:x/y.git"), "git@github.com:x/y.git");
  });
});
