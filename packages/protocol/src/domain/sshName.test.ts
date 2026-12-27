import { Schema } from "effect";
import { assert, test } from "ubqtest";

import { SshName } from "./sshName.ts";

test("SSH names are plain destinations", () => {
  const valid = Schema.is(SshName);

  for (const name of [
    "workshop",
    "Workshop_2",
    "worker@shop.example",
    "192.0.2.11",
    "user@2001:db8::1",
  ]) {
    assert(valid(name), name);
  }

  for (const name of [
    "",
    "-oProxyCommand=evil",
    "-workshop",
    "user@-target",
    "user@one@two",
    "localhost -oProxyCommand=evil",
    "shop\n",
    "shop\u0000",
    "ssh://shop",
    "IPv6:[2001:db8::1]",
    "user@203.0.113.10:22",
  ]) {
    assert(!valid(name), name);
  }
});
