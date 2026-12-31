import { assert, test } from "ubqtest";

import { showUnseen } from "./untrustedText.ts";

const hidden = [
  0x00_09, 0x00_ad, 0x03_4f, 0x11_5f, 0x11_60, 0x17_b4, 0x17_b5, 0x18_0b, 0x18_0f, 0x20_0b, 0x20_28,
  0x20_2e, 0x28_00, 0x31_64, 0xfe_00, 0xfe_0e, 0xfe_0f, 0xff_a0, 0xe_00_41, 0xe_01_00,
];

test("text someone approves shows every character they couldn't otherwise see", () => {
  for (const code of hidden) {
    assert.equal(showUnseen(`orchard${String.fromCodePoint(code)}api`), "orchard\u{FFFD}api");
  }
});

test("text someone approves keeps emoji whole", () => {
  for (const emoji of ["\u{2699}\u{FE0F}", "👩‍💻", "🏳️‍🌈", "1️⃣", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "👍🏽", "🐸"]) {
    assert.equal(showUnseen(`${emoji} Orchard`), `${emoji} Orchard`);
  }
});

test("text someone approves shows what is hidden beside an emoji", () => {
  assert.equal(showUnseen("\u{2699}\u{FE0F}\u{FE0F}"), "\u{2699}\u{FE0F}\u{FFFD}");
  assert.equal(showUnseen("\u{1F438}\u{FE0F}"), "\u{1F438}\u{FFFD}");
  assert.equal(showUnseen("\u{1F438}\u{200D}"), "\u{1F438}\u{FFFD}");
  assert.equal(showUnseen("\u{2699}\u{34F}"), "\u{2699}\u{FFFD}");
});
