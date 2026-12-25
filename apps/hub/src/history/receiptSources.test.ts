import { randomUUID } from "node:crypto";

import { assert, test } from "ubqtest";

import { receiptKeys } from "./receiptSources.ts";

test("a saved item is found by its receipt, from before and after it finished", () => {
  const item = randomUUID();
  const save = randomUUID();

  for (const status of ["SavingToLibrary", "SavedToLibrary"]) {
    const body = JSON.stringify({ item, save, status });

    assert.deepEqual(
      receiptKeys({ kind: "result", at: null, model: null, turn: null, call: "one", body }),
      [`library:${item}:${save}`],
    );
  }
});
