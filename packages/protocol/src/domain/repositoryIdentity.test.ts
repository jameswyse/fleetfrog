import { Option } from "effect";
import { assert, test } from "ubqtest";

import examples from "./repositoryIdentity.examples.json" with { type: "json" };
import { remoteKey } from "./repositoryIdentity.ts";

test("every form of a remote gives the key the agent reports", () => {
  for (const { remote, key } of examples) {
    assert.equal<string | null>(Option.getOrNull(remoteKey(remote)), key, remote);
  }
});
