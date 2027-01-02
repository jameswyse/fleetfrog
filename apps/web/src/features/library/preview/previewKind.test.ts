import { assert, test } from "ubqtest";

import { previewKind } from "./previewKind.ts";

const workbook = {
  mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  size: 2048,
};

const document = {
  mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  size: 2048,
};

test("a Word document opens as text in the dashboard and has no preview in a chat", () => {
  assert.equal(previewKind(document), "word");
  assert.equal(previewKind(document, "chat"), "none");
  assert.equal(previewKind({ mediaType: "application/msword", size: 2048 }), "none");
});

test("a workbook opens as tables in the dashboard and has no preview in a chat", () => {
  assert.equal(previewKind(workbook), "workbook");
  assert.equal(previewKind(workbook, "dashboard"), "workbook");
  assert.equal(previewKind(workbook, "chat"), "none");
  assert.equal(previewKind({ mediaType: "application/vnd.ms-excel", size: 2048 }), "none");
  assert.equal(previewKind({ mediaType: "text/csv", size: 2048 }, "chat"), "table");
});
