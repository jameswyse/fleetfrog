import { Redacted, RegExp } from "effect";

import { minSearchLength } from "@fleetfrog/protocol/domain/history";

import type { Html } from "effect/ui/html";

import type { SourceRange } from "@fleetfrog/protocol/transcript/sourceLines";

import type { SearchText } from "./sessionQueries.ts";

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
      "scroll-my-32 rounded-xs bg-changes-soft font-semibold text-changes data-current:bg-changes data-current:text-surface",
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

function placeAt(body: string, from: number) {
  const lead = body.slice(from).match(/^[^\p{L}\p{N}]{0,20}/u)?.[0].length ?? 0;
  const plain = body.slice(from + lead).match(/^[^\n*_~`"|#<>()[\]{}\\]{1,80}/u)?.[0] ?? "";
  const words = plain.trimEnd();

  const phrases = Array.from(words.matchAll(/\S+/gu), ({ index, 0: word }) =>
    words.slice(0, index + word.length),
  );

  return (
    phrases.find((phrase) => matchesOf(body, phrase).length === 1) ??
    (words.length < minSearchLength ? "" : words)
  );
}

export function findIn(
  body: string,
  { text, match }: { readonly text: typeof SearchText.Type; readonly match: number | null },
) {
  const searched = Redacted.value(text).trim();

  if (match === null) {
    return { phrase: searched, matches: matchesOf(body, searched), current: null };
  }

  const from = Array.from(body).slice(0, match).join("").length;
  const phrase = searched === "" ? placeAt(body, from) : searched;
  const matches = matchesOf(body, phrase);

  const current = matches.findIndex((found) =>
    searched === "" ? found.from >= from : found.from === from,
  );

  return { phrase, matches, current: current === -1 ? null : current };
}
