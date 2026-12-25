import { Redacted, RegExp } from "effect";

import type { Html } from "effect/ui/html";

import type { SourceRange } from "@fleetfrog/protocol/transcript/sourceLines";

import type { FoundText, SearchText } from "./sessionQueries.ts";

const { RegExp: Pattern, escape } = RegExp;

const foldDottedCapital = (text: string) => text.replaceAll("İ", "i");

type Wanted = string | ReadonlyArray<string>;

export function matchesOf(body: string, wanted: Wanted): ReadonlyArray<SourceRange> {
  const phrases = (typeof wanted === "string" ? [wanted] : wanted).filter(
    (phrase) => phrase !== "",
  );

  if (phrases.length === 0) {
    return [];
  }

  const pattern = new Pattern(
    phrases.map((phrase) => escape(foldDottedCapital(phrase))).join("|"),
    "giu",
  );

  return Array.from(foldDottedCapital(body).matchAll(pattern), ({ index, 0: found }) => ({
    from: index,
    to: index + found.length,
  }));
}

export const hasMatch = (body: string, phrase: string) => matchesOf(body, phrase).length > 0;

const leadingContext = 16;

export function nearMatch(snippet: string, wanted: Wanted) {
  const matchAt = matchesOf(snippet, wanted)[0]?.from ?? snippet.length;
  const cut = matchAt - leadingContext;

  if (cut <= 0 || matchAt === snippet.length) {
    return snippet;
  }

  const space = snippet.slice(cut, matchAt).search(/\s/);

  return "…" + snippet.slice(cut + space + 1);
}

export const mark = <M>(
  h: Html.H<M>,
  {
    key,
    matches,
    text,
  }: { readonly key: string; readonly matches?: ReadonlyArray<number>; readonly text: string },
) =>
  h.mark
    .key(key)
    .attr("data-match", matches?.join(" "))
    .class(
      "scroll-my-32 rounded-xs bg-changes-soft font-semibold text-changes data-current:bg-changes data-current:text-surface",
    )
    .children(text);

export function highlighted<M>(
  h: Html.H<M>,
  body: string,
  wanted: Wanted,
  earlier?: ReadonlyArray<number>,
) {
  const matches = matchesOf(body, wanted);

  return [
    ...matches.flatMap(({ from, to }, index) => [
      body.slice(matches[index - 1]?.to ?? 0, from),
      mark(h, {
        key: String(from),
        text: body.slice(from, to),
        ...(earlier && { matches: earlier.map((count) => count + index) }),
      }),
    ]),
    body.slice(matches.at(-1)?.to ?? 0),
  ];
}

export function countingHighlighter(phrase: string) {
  let shown = 0;

  return {
    phrase,
    highlight: <M>(h: Html.H<M>, body: string) => {
      shown += matchesOf(body, phrase).length;

      return highlighted(h, body, phrase);
    },
    shown: () => shown,
  };
}

export type Highlighter = ReturnType<typeof countingHighlighter>;

export const recordedText = <M>(h: Html.H<M>, body: string, phrase: string) =>
  h.p
    .attr("dir", "auto")
    .class("wrap-anywhere whitespace-pre-wrap")
    .children(highlighted(h, body, phrase));

function phraseAt(body: string, { offset, length }: FoundText) {
  const found = Array.from(body).slice(offset);

  return length === undefined
    ? (found.join("").match(/^\S{1,80}/u)?.[0] ?? "")
    : found.slice(0, length).join("");
}

export function findIn(
  body: string,
  { text, match }: { readonly text: typeof SearchText.Type; readonly match: FoundText | null },
) {
  const searched = Redacted.value(text).trim();

  if (match === null) {
    return { phrase: searched, matches: matchesOf(body, searched), current: null };
  }

  const from = Array.from(body).slice(0, match.offset).join("").length;
  const phrase = searched || phraseAt(body, match);
  const matches = matchesOf(body, phrase);

  const current = matches.findIndex((found) => found.from === from);

  return { phrase, matches, current: current === -1 ? null : current };
}
