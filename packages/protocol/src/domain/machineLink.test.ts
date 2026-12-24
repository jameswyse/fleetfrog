import { Schema } from "effect";
import { assert, test } from "ubqtest";

import { MachineLinks } from "./machineLink.ts";

const accepted = Schema.is(MachineLinks);

test("a link opens a web page, on the network or the internet, and nothing else", () => {
  const opens = (address: string) => accepted([{ name: "Monitoring", address }]);

  assert.deepEqual(
    [
      "https://monitor.example.test/system/pump?tab=cpu#disk",
      "http://192.0.2.10:8090",
      "http://[2001:db8::1]/",
      "HTTPS://pump",
    ].filter((address) => !opens(address)),
    [],
  );
  assert.deepEqual(
    [
      "",
      "monitor.example.test",
      "monitor:8090",
      "/system/pump",
      "//monitor.example.test",
      "https:monitor.example.test",
      "https://",
      "javascript:alert(1)//http://monitor.example.test",
      "data:text/html,http://monitor.example.test",
      "file:///etc/hosts",
      "ssh://pump",
    ].filter(opens),
    [],
  );
});

test("a machine's links have different names", () => {
  const address = "https://monitor.example.test";

  assert(
    accepted([
      { name: "Monitoring", address },
      { name: "Router", address },
    ]),
  );
  assert(
    !accepted([
      { name: "Monitoring", address },
      { name: "Monitoring", address: "http://pump" },
    ]),
  );
});
