import { assert, test } from "ubqtest";

import { formatLinkSpeed, shownLink } from "./networkLink.ts";

test("a link speed is shown in the unit people know it by", () => {
  assert.deepEqual([100e6, 1e9, 2.5e9, 10e9, 40e9].map(formatLinkSpeed), [
    "100 Mb/s",
    "1 Gb/s",
    "2.5 Gb/s",
    "10 Gb/s",
    "40 Gb/s",
  ]);
});

test("each kind of link is named, with its speed when the agent reports one", () => {
  const described = (type: string, bitsPerSecond?: number) =>
    shownLink({ type, ...(bitsPerSecond !== undefined && { bitsPerSecond }) })?.description;

  assert.deepEqual(
    [
      described("ethernet", 1e9),
      described("ethernet"),
      described("wifi"),
      described("cellular"),
      described("virtual"),
      described("vpn"),
    ],
    ["Ethernet, 1 Gb/s", "Ethernet", "Wi-Fi", "Mobile data", "Virtual adapter", "VPN"],
  );
});

test("a kind of link this dashboard doesn't know, or none, shows nothing", () => {
  assert.equal(shownLink({ type: "satellite" }), null);
  assert.equal(shownLink(undefined), null);
});
