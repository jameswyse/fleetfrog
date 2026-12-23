import { assert, test } from "ubqtest";

import { savedFile } from "../testLibrary.ts";
import { fileBeside } from "./fileBeside.ts";

const files = [
  savedFile("report.md"),
  savedFile("flow.png"),
  savedFile("charts/flow.png"),
  savedFile("charts/notes.md"),
  savedFile("site plan.png"),
];

for (const [document, url, path] of [
  ["report.md", "charts/flow.png", "charts/flow.png"],
  ["report.md", "./flow.png?raw=1#top", "flow.png"],
  ["report.md", "site%20plan.png", "site plan.png"],
  ["charts/notes.md", "flow.png", "charts/flow.png"],
  ["charts/notes.md", "../flow.png", "flow.png"],
] as const) {
  test(`${url} in ${document} is the version's own ${path}`, () => {
    assert.equal(fileBeside(files, document, url)?.path, path);
  });
}

for (const url of [
  "https://example.test/flow.png",
  "//example.test/flow.png",
  "javascript:alert(1)",
  "data:image/png;base64,AAAA",
  "/flow.png",
  "\\flow.png",
  "../flow.png",
  "%2e%2e/flow.png",
  "charts/../../flow.png",
  "#results",
  "other.png",
]) {
  test(`${url} is not a file of the version`, () => {
    assert.equal(fileBeside(files, "report.md", url), undefined);
  });
}
