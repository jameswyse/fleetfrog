import { assert, describe, test } from "ubqtest";

import { formatBytes } from "./formatBytes.ts";

const local = (value: number) =>
  new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value);

describe("formatBytes", () => {
  test("uses decimal units with a decimal place only for small values", () => {
    assert.equal(formatBytes(850), "850 bytes");
    assert.equal(formatBytes(4_200_000), `${local(4.2)} MB`);
    assert.equal(formatBytes(312_000_000), "312 MB");
  });

  test("moves to the next unit when rounding would reach a thousand", () => {
    assert.equal(formatBytes(999_600), "1 MB");
    assert.equal(formatBytes(999_400), "999 KB");
  });
});
