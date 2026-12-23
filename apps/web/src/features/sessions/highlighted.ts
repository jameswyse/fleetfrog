import { RegExp } from "effect";

import type { Html } from "effect/ui/html";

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

const marked = <M>(h: Html.H<M>, parts: ReadonlyArray<string>) =>
  parts.map((text, index) =>
    index % 2 === 1
      ? h.mark
          .key(String(index))
          .class(
            "scroll-mt-48 scroll-mb-40 rounded-xs bg-changes-soft font-semibold text-changes lg:scroll-mt-32",
          )
          .children(text)
      : text,
  );

export const highlighted = <M>(h: Html.H<M>, body: string, phrase: string) =>
  marked(h, split(body, phrase));

export function markedAt<M>(h: Html.H<M>, body: string, offset: number) {
  const before = Array.from(body).slice(0, offset).join("");
  const word = body.slice(before.length).match(/^\S{1,80}/u)?.[0];

  return word === undefined
    ? [body]
    : marked(h, [before, word, body.slice(before.length + word.length)]);
}
