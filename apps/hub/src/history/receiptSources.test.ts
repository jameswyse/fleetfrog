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

test("Executor can return an escaped save or comment receipt inside another result", () => {
  const save = randomUUID();
  const item = randomUUID();
  const comment = randomUUID();
  const result = { kind: "result", at: null, model: null, turn: null, call: "one" } as const;
  const returned = JSON.stringify({ status: "SavedToLibrary", save });
  const added = { status: "CommentedInLibrary", action: "add", item, comment };

  for (const body of [
    returned,
    JSON.stringify({ text: returned }),
    JSON.stringify(JSON.stringify({ text: returned })),
  ]) {
    assert.deepEqual(receiptKeys({ ...result, body }), [`library:${save}`]);
  }

  assert.deepEqual(
    receiptKeys({ ...result, body: JSON.stringify({ text: JSON.stringify(added) }) }),
    [`comment:${item}:${comment}`],
  );
  assert.equal(
    receiptKeys({ ...result, body: JSON.stringify({ ...added, action: "edit" }) }),
    null,
  );
});
