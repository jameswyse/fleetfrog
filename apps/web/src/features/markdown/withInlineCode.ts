import { inlineCodeClass } from "./markdownViews.ts";

import type { Html } from "effect/ui/html";

const codeSpan = /`([^`\n]+)`/u;

export function withInlineCode<M>(h: Html.H<M>, text: string) {
  return text
    .split(codeSpan)
    .map((part, index) =>
      index % 2 === 0
        ? part
        : h.code.key(`code-${index}`).attr("dir", "ltr").class(inlineCodeClass).children(part),
    );
}
