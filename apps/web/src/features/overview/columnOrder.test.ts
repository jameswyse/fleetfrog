import { assert, test } from "ubqtest";

import { inColumnOrder, rearrangedColumns } from "./columnOrder.ts";

type Column = "project" | "machine" | "prompts" | "started";

const columns: ReadonlyArray<{ readonly column: Column }> = [
  { column: "project" },
  { column: "machine" },
  { column: "prompts" },
  { column: "started" },
];

const placed = (order: ReadonlyArray<Column>) =>
  inColumnOrder(columns, order).map(({ column }) => column);

test("a column added since the order was saved follows the one it normally follows", () => {
  assert.deepEqual(placed(["started", "machine", "project"]), [
    "started",
    "machine",
    "prompts",
    "project",
  ]);
});

test("a new first column comes first", () => {
  assert.deepEqual(placed(["started", "prompts", "machine"]), [
    "project",
    "started",
    "prompts",
    "machine",
  ]);
});

test("moving columns on a page without one of them keeps that one's place", () => {
  assert.deepEqual(
    rearrangedColumns(
      columns,
      ["machine", "project", "prompts", "started"],
      ["started", "machine", "prompts"],
    ),
    ["started", "project", "machine", "prompts"],
  );
});

test("moving the columns back to where they started follows later changes to the default", () => {
  assert.deepEqual(
    rearrangedColumns(
      columns,
      ["started", "project", "machine", "prompts"],
      ["project", "machine", "prompts", "started"],
    ),
    [],
  );
});
