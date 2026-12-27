import { assert, test } from "ubqtest";

import { groupSymbols } from "./groupSymbols.ts";
import { namedIcon } from "./iconLibrary.ts";

test("suggested group symbols match the drawings in the icon picker", () => {
  for (const [name, symbol] of groupSymbols) {
    assert.deepEqual(namedIcon(name), symbol, name);
  }
});
