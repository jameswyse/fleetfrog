import { File, FileCode, FileImage, FileText } from "lucide";
import { assert, test } from "ubqtest";

import { fileIcon } from "./fileName.ts";

test("a file's icon says whether it's a document, a picture, code or something else", () => {
  for (const [path, icon] of [
    ["SKILL.md", FileText],
    ["notes/beds.txt", FileText],
    ["assets/bed.png", FileImage],
    ["assets/bed.svg", FileImage],
    ["scripts/spread.sh", FileCode],
    ["scripts/SPREAD.PY", FileCode],
    ["config.json", FileCode],
    ["assets/beds.zip", File],
    ["LICENSE", File],
  ] as const) {
    assert.equal(fileIcon(path), icon, path);
  }
});
