import { Redacted, RegExp } from "effect";

import type { Html } from "effect/ui/html";

import type { SourceRange } from "@fleetfrog/protocol/transcript/sourceLines";

import type { SearchText } from "./sessionQueries.ts";

const { RegExp: Pattern, escape } = RegExp;

const foldDottedCapital = (text: string) => text.replaceAll("İ", "i");

export function matchesOf(body: string, phrase: string): ReadonlyArray<SourceRange> {
  if (phrase === "") {
    return [];
  }

  const pattern = new Pattern(escape(foldDottedCapital(phrase)), "giu");

  return Array.from(foldDottedCapital(body).matchAll(pattern), ({ index, 0: found }) => ({
    from: index,
    to: index + found.length,
  }));
}

export const hasMatch = (body: string, phrase: string) => matchesOf(body, phrase).length > 0;

const leadingContext = 16;

export function nearMatch(snippet: string, phrase: string) {
  const matchAt = matchesOf(snippet, phrase)[0]?.from ?? snippet.length;
  const cut = matchAt - leadingContext;

  if (cut <= 0 || matchAt === snippet.length) {
    return snippet;
  }

  const space = snippet.slice(cut, matchAt).search(/\s/);

  return "…" + snippet.slice(cut + space + 1);
}

export const mark = <M>(
  h: Html.H<M>,
  { key, match, text }: { readonly key: string; readonly match: number; readonly text: string },
) =>
  h.mark
    .key(key)
    .attr("data-match", String(match))
    .class(
      "scroll-my-32 rounded-xs bg-changes-soft font-semibold text-changes data-current:bg-changes data-current:text-surface",
    )
    .children(text);

export function highlighted<M>(h: Html.H<M>, body: string, phrase: string, earlier = 0) {
  const matches = matchesOf(body, phrase);

  return [
    ...matches.flatMap(({ from, to }, index) => [
      body.slice(matches[index - 1]?.to ?? 0, from),
      mark(h, { key: String(from), match: earlier + index, text: body.slice(from, to) }),
    ]),
    body.slice(matches.at(-1)?.to ?? 0),
  ];
}

export function countingHighlighter(
  phrase: string,
  isRecorded: (line: string) => boolean = () => true,
) {
  let shown = 0;
  let onlyRecorded = true;

  return {
    phrase,
    highlight: <M>(h: Html.H<M>, body: string) => {
      const earlier = shown;
      shown += matchesOf(body, phrase).length;
      onlyRecorded &&= body
        .split("\n")
        .every((line) => !hasMatch(line, phrase) || isRecorded(line));

      return highlighted(h, body, phrase, earlier);
    },
    showsAll: (matches: ReadonlyArray<SourceRange>) => onlyRecorded && shown === matches.length,
  };
}

export type Highlighter = ReturnType<typeof countingHighlighter>;

export const recordedText = <M>(h: Html.H<M>, body: string, phrase: string) =>
  h.p
    .attr("dir", "auto")
    .class("wrap-anywhere whitespace-pre-wrap")
    .children(highlighted(h, body, phrase));

function placeAt(body: string, from: number) {
  const words =
    body
      .slice(from)
      .match(
        /^[^\s\p{L}\p{N}]*[\p{L}\p{N}_]*(?:[^\n*_~`"|#<>()[\]{}\\]|(?<=[\p{L}\p{N}])_(?=[\p{L}\p{N}])){0,80}/u,
      )?.[0]
      .trimEnd() ?? "";

  const phrases = Array.from(words.matchAll(/\S+/gu), ({ index, 0: word }) =>
    words.slice(0, index + word.length),
  );

  return phrases.find((phrase) => matchesOf(body, phrase).length === 1) ?? words;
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

  const current = matches.findIndex((found) => found.from === from);

  return { phrase, matches, current: current === -1 ? null : current };
}
