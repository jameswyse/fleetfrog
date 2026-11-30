import { assert, describe, test } from "ubqtest";

import { shortProcessorName } from "./systemFormat.ts";

describe("shortProcessorName", () => {
  test("keeps the maker, family and model, dropping marks, clock speed and core count", () => {
    assert.equal(shortProcessorName("AMD EPYC 7302P 16-Core Processor"), "AMD EPYC 7302P");
    assert.equal(
      shortProcessorName("Intel(R) Core(TM) i7-8700K CPU @ 3.70GHz"),
      "Intel Core i7-8700K",
    );
    assert.equal(
      shortProcessorName("12th Gen Intel(R) Core(TM) i7-1260P"),
      "12th Gen Intel Core i7-1260P",
    );
    assert.equal(shortProcessorName("Apple M2 Max"), "Apple M2 Max");
  });
});
