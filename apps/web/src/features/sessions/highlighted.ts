import { RegExp } from "effect";

import type { Html } from "effect/ui/html";

import type { SourceRange } from "@fleetfrog/protocol/transcript/sourceLines";

const { RegExp: Pattern, escape } = RegExp;

function split(body: string, phrase: string) {
  return phrase === "" ? [body] : body.split(new Pattern(`(${escape(phrase)})`, "iu"));
}

export const hasMatch = (body: string, phrase: string) => split(body, phrase).length > 1;

const leadingContext = 16;

export function nearMatch(snippet: string, phrase: string) {
  const [before] = split(snippet, phrase);

  const matchAt = before?.length ?? 0;
  const cut = matchAt - leadingContext;

  if (cut <= 0 || matchAt === snippet.length) {
    return snippet;
  }

  const space = snippet.slice(cut, matchAt).search(/\s/);

  return "…" + snippet.slice(cut + space + 1);
}

export const mark = <M>(h: Html.H<M>, key: string, text: string) =>
  h.mark
    .key(key)
    .class(
      "scroll-mt-48 scroll-mb-40 rounded-xs bg-changes-soft font-semibold text-changes lg:scroll-mt-32",
    )
    .children(text);

const marked = <M>(h: Html.H<M>, parts: ReadonlyArray<string>) =>
  parts.map((text, index) => (index % 2 === 1 ? mark(h, String(index), text) : text));

export const highlighted = <M>(h: Html.H<M>, body: string, phrase: string) =>
  marked(h, split(body, phrase));

export function matchesOf(body: string, phrase: string): ReadonlyArray<SourceRange> {
  return phrase === ""
    ? []
    : Array.from(body.matchAll(new Pattern(escape(phrase), "giu")), ({ index, 0: found }) => ({
        from: index,
        to: index + found.length,
      }));
}

export function wordAt(body: string, offset: number): SourceRange | null {
  const from = Array.from(body).slice(0, offset).join("").length;
  const word = body.slice(from).match(/^\S{1,80}/u)?.[0];

  return word === undefined ? null : { from, to: from + word.length };
}

export function markedAt<M>(h: Html.H<M>, body: string, offset: number) {
  const word = wordAt(body, offset);

  return word === null
    ? [body]
    : marked(h, [body.slice(0, word.from), body.slice(word.from, word.to), body.slice(word.to)]);
}
