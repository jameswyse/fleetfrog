import { assert, test } from "ubqtest";

import { previewKind } from "./previewKind.ts";

const workbook = {
  mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  size: 2048,
};

test("a workbook opens as tables in the dashboard and has no preview in a chat", () => {
  assert.equal(previewKind(workbook), "workbook");
  assert.equal(previewKind(workbook, "dashboard"), "workbook");
  assert.equal(previewKind(workbook, "chat"), "none");
  assert.equal(previewKind({ mediaType: "application/vnd.ms-excel", size: 2048 }), "none");
  assert.equal(previewKind({ mediaType: "text/csv", size: 2048 }, "chat"), "table");
});
