import { editedLines } from "../../diff/editedLines.ts";

import type { Html } from "effect/ui/html";

import type { ComparedLine } from "./compareText.ts";

const markLooks = {
  same: "",
  removed: "bg-deleted/25",
  added: "bg-inserted/25",
};

export function lineContent<M>(h: Html.H<M>, line: ComparedLine) {
  if (line.kind === "skipped") {
    return [`${line.count.toLocaleString()} unchanged lines`];
  }

  const { kind, text, marks } = line;

  return [
    ...marks.flatMap(({ from, to }, index) => [
      text.slice(marks[index - 1]?.to ?? 0, from),
      h.mark
        .key(String(index))
        .class("rounded-xs text-inherit underline underline-offset-3 " + markLooks[kind])
        .children(text.slice(from, to)),
    ]),
    text.slice(marks.at(-1)?.to ?? 0),
  ];
}

export const comparedLines = <M>(h: Html.H<M>, lines: ReadonlyArray<ComparedLine>) =>
  editedLines(
    h,
    lines.map((line) => ({ kind: line.kind, content: lineContent(h, line) })),
  );
