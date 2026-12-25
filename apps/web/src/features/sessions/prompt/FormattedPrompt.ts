import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { ChevronRight } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { holdsOwnWords } from "@fleetfrog/protocol/transcript/personWords";
import {
  promptParts,
  type PromptPart,
  type TaggedPart,
} from "@fleetfrog/protocol/transcript/promptParts";

import { codeBlock } from "../../code/codeBlock.ts";
import { inlineCodeClass } from "../../markdown/markdownViews.ts";
import { findIn, mark, recordedText } from "../highlighted.ts";
import { revealMatch } from "../revealMatch.ts";
import { FoundText, SearchText } from "../sessionQueries.ts";
import { blockLabel } from "./blockLabel.ts";
import { copySource } from "./copySource.ts";

import type { View } from "effect/ui";

import type { SourceRange } from "@fleetfrog/protocol/transcript/sourceLines";

interface Reading {
  readonly source: string;
  readonly matches: ReadonlyArray<SourceRange>;
  readonly shown: Set<number>;
  readonly cut: boolean;
}

const longestOpenBlock = { lines: 8, characters: 600 };
const longestField = 160;
const previewLength = 160;

const overlaps = (left: SourceRange, right: SourceRange) =>
  left.from < right.to && right.from < left.to;

function leaf<M>(
  h: Html.H<M>,
  { source, matches, shown }: Reading,
  range: SourceRange,
  whole: SourceRange = range,
) {
  const pieces: Array<string | View.Content<M>> = [];
  let cursor = range.from;

  for (const [index, match] of matches.entries()) {
    if (overlaps(match, range)) {
      const from = Math.max(match.from, cursor);
      const to = Math.min(match.to, range.to);

      pieces.push(
        source.slice(cursor, from),
        mark(h, { key: String(from), matches: [index], text: source.slice(from, to) }),
      );
      shown.add(index);
      cursor = to;
    }
  }

  return h.span
    .key(String(range.from))
    .attrs({
      "data-from": String(range.from),
      "data-to": String(range.to),
      "data-whole-from": String(whole.from),
      "data-whole-to": String(whole.to),
    })
    .children(...pieces, source.slice(cursor, range.to));
}

const writing =
  /(?<!`)(?<ticks>`+)(?!`)(?<code>[^\n]*?[^`\n])\k<ticks>(?!`)|^#{1,6} [^\n]+|\*\*(?=\S)[^*\n]+(?<=\S)\*\*/gm;

function written<M>(
  h: Html.H<M>,
  reading: Reading,
  range: SourceRange,
): ReadonlyArray<View.Content<M>> {
  const pieces: Array<View.Content<M>> = [];
  let cursor = range.from;

  const addText = (to: number) => {
    if (to > cursor) {
      pieces.push(leaf(h, reading, { from: cursor, to }));
    }
  };

  for (const { index, 0: found, groups } of reading.source
    .slice(range.from, range.to)
    .matchAll(writing)) {
    const from = range.from + index;
    const to = from + found.length;
    const { ticks, code } = groups ?? {};

    addText(from);

    if (ticks !== undefined && code !== undefined) {
      const inner = { from: from + ticks.length, to: to - ticks.length };

      pieces.push(
        h.span.key(`code-${from}`).children(
          h.code
            .attr("dir", "ltr")
            .class(inlineCodeClass)
            .children(leaf(h, reading, inner, { from, to })),
        ),
      );
    } else {
      pieces.push(
        h.span
          .key(`strong-${from}`)
          .class("font-semibold")
          .children(
            found.startsWith("#")
              ? written(h, reading, { from: from + found.indexOf(" "), to }).toSpliced(
                  0,
                  0,
                  leaf(h, reading, { from, to: from + found.indexOf(" ") }),
                )
              : leaf(h, reading, { from, to }),
          ),
      );
    }

    cursor = to;
  }

  addText(range.to);

  return pieces;
}

function lineCount(source: string, { from, to }: SourceRange) {
  return source.slice(from, to).trim().split("\n").length;
}

const fitsOneLine = (source: string, { parts, body }: TaggedPart) =>
  (parts.length === 0 || (parts.length === 1 && parts[0]?.kind === "text")) &&
  body.to - body.from <= longestField &&
  !source.slice(body.from, body.to).trim().includes("\n");

function firstWords(source: string, parts: ReadonlyArray<PromptPart>): string {
  let words = "";

  for (const part of parts) {
    if (words.length > previewLength) {
      break;
    }

    words +=
      (part.kind === "tagged"
        ? firstWords(source, part.parts)
        : source.slice(part.from, Math.min(part.to, part.from + previewLength))) + " ";
  }

  return words.replace(/\s+/g, " ").trim().slice(0, previewLength);
}

const tellingAttribute = /(?:^|\s)(?:file|filename|label|name|path|title)=(?:"([^"]+)"|'([^']+)')/;

function tellingName(attributes: string) {
  const found = tellingAttribute.exec(attributes);

  return found?.[1] ?? found?.[2] ?? null;
}

function labelled<M>(
  h: Html.H<M>,
  { source, matches, shown }: Reading,
  part: TaggedPart,
  className = "",
) {
  const opening = { from: part.from, to: part.body.from };
  const found = matches.findIndex((match) => overlaps(match, opening));
  const label = blockLabel(part.name);
  const name = tellingName(part.attributes);

  if (found !== -1) {
    shown.add(found);
  }

  return h.span
    .attrs({
      "data-from": String(opening.from),
      "data-to": String(opening.to),
      "data-label": "",
      title: source.slice(opening.from, opening.to),
    })
    .class("min-w-0 wrap-anywhere text-ink-muted " + className)
    .children(
      h.span
        .class("font-medium")
        .children(found === -1 ? label : mark(h, { key: "label", matches: [found], text: label })),
      name !== null && h.bdi.key("name").class("ms-2 text-ink").children(name),
    );
}

function field<M>(h: Html.H<M>, reading: Reading, part: TaggedPart) {
  return h.div
    .key(String(part.from))
    .class("flex flex-wrap gap-x-3 gap-y-0.5 px-3 py-1.5")
    .children(
      labelled(h, reading, part),
      part.parts.length === 0
        ? h.span.key("empty").class("text-ink-muted").children("Empty")
        : h.span
            .key("value")
            .attr("dir", "auto")
            .class("min-w-0 wrap-anywhere")
            .children(part.parts.flatMap((value) => written(h, reading, value))),
    );
}

function section<M>(
  h: Html.H<M>,
  reading: Reading,
  part: TaggedPart,
  content: ReadonlyArray<View.Content<M>>,
) {
  const { source, matches, cut } = reading;
  const loading = cut && part.to >= source.length;
  const lines = lineCount(source, part.body);
  const otherAttributes = part.attributes.replace(tellingAttribute, "").trim();

  const open =
    (!loading &&
      lines <= longestOpenBlock.lines &&
      part.body.to - part.body.from <= longestOpenBlock.characters) ||
    matches.some((match) => overlaps(match, part.body));

  return h.details
    .key(String(part.from))
    .attr("open", open ? "" : undefined)
    .children(
      h.summary
        .class(
          "flex min-h-8 cursor-pointer list-none items-center gap-2 px-3 py-1.5 -outline-offset-2 max-xs:flex-wrap hover:bg-fill-hover [&::-webkit-details-marker]:hidden",
        )
        .children(
          Icon(
            h,
            ChevronRight,
            "size-3.5 text-ink-muted rtl:-scale-x-100 [details[open]>summary>&]:rotate-90",
          ),
          labelled(
            h,
            reading,
            part,
            "[details:not([open])>summary>&]:truncate max-sm:[details:not([open])>summary>&]:max-w-1/2 max-xs:[details:not([open])>summary>&]:max-w-2/3",
          ),
          h.span
            .attr("dir", "auto")
            .class(
              "min-w-0 flex-1 truncate text-ink-muted select-none max-xs:line-clamp-2 max-xs:basis-full [details[open]>summary>&]:invisible max-xs:[details[open]>summary>&]:hidden",
            )
            .children(firstWords(source, part.parts)),
          h.span
            .class("shrink-0 text-xs text-ink-muted tabular-nums select-none")
            .children(!loading && plural(lines, "line")),
        ),
      h.div
        .class("space-y-2 ps-8.5 pe-3 pt-0.5 pb-3 max-xs:ps-3")
        .children(
          otherAttributes !== "" &&
            h.p
              .key("attributes")
              .attr("dir", "ltr")
              .class("font-mono text-xs wrap-anywhere text-ink-muted")
              .children(otherAttributes),
          content,
        ),
    );
}

interface SlashCommand {
  readonly parts: ReadonlyArray<TaggedPart>;
  readonly name: TaggedPart;
  readonly words: ReadonlyArray<PromptPart>;
}

function slashCommand({ source, matches }: Reading, group: ReadonlyArray<TaggedPart>) {
  const named = (tag: string) => group.find((part) => part.name === tag);
  const textOf = (part: TaggedPart) => source.slice(part.body.from, part.body.to).trim();

  const name = named("command-name");
  const words = named("command-args");
  const message = named("command-message");

  if (name === undefined || name.parts.length === 0) {
    return null;
  }

  const repeats = message !== undefined && textOf(name).replace(/^\//, "") === textOf(message);
  const parts = [name, words, repeats ? message : undefined].filter((part) => part !== undefined);
  const shown = [name.body, ...(words === undefined ? [] : [words.body])];

  const finds = (match: SourceRange, ranges: ReadonlyArray<SourceRange>) =>
    ranges.some((range) => overlaps(match, range));

  return matches.some((match) => finds(match, parts) && !finds(match, shown))
    ? null
    : ({ parts, name, words: words?.parts ?? [] } satisfies SlashCommand);
}

function commandLine<M>(h: Html.H<M>, reading: Reading, { name, words }: SlashCommand) {
  return h.p
    .key(`command-${name.from}`)
    .class("max-w-prose wrap-anywhere whitespace-pre-wrap")
    .children(
      h.span
        .class("font-semibold")
        .children(name.parts.flatMap((part) => written(h, reading, part))),
      " ",
      words.flatMap((part) => written(h, reading, part)),
    );
}

function partsView<M>(
  h: Html.H<M>,
  reading: Reading,
  parts: ReadonlyArray<PromptPart>,
  place: "prompt" | "setup" | "block",
): ReadonlyArray<View.Content<M>> {
  const views: Array<View.Content<M>> = [];
  let group: Array<TaggedPart> = [];

  const addBlocks = (blocks: ReadonlyArray<TaggedPart>) => {
    const [first] = blocks;

    if (first !== undefined) {
      views.push(
        h.div
          .key(`blocks-${first.from}`)
          .class(
            "divide-y divide-line text-[0.8125rem] leading-normal " +
              (place === "block"
                ? "-mx-3"
                : "overflow-hidden rounded-md border border-line bg-fill"),
          )
          .children(
            blocks.map((part) =>
              fitsOneLine(reading.source, part)
                ? field(h, reading, part)
                : section(h, reading, part, partsView(h, reading, part.parts, "block")),
            ),
          ),
      );
    }
  };

  const closeGroup = () => {
    const command = slashCommand(reading, group);

    if (command === null) {
      addBlocks(group);
    } else {
      const others = group.filter((part) => !command.parts.includes(part));

      addBlocks(others.filter((part) => part.from < command.name.from));
      views.push(commandLine(h, reading, command));
      addBlocks(others.filter((part) => part.from > command.name.from));
    }

    group = [];
  };

  for (const part of parts) {
    if (part.kind === "tagged" && !holdsOwnWords(part.name)) {
      group.push(part);
      continue;
    }

    closeGroup();

    const { from, to } = part;
    const key = `${part.kind}-${from}`;

    if (part.kind === "tagged") {
      views.push(
        h.div
          .key(key)
          .class("space-y-3")
          .children(
            h.div
              .key("label")
              .class("text-xs")
              .children(labelled(h, reading, part)),
            partsView(h, reading, part.parts, place),
          ),
      );
    } else if (part.kind === "code") {
      views.push(
        h.div.key(key).children(
          codeBlock(
            h,
            {
              code: reading.source.slice(part.body.from, part.body.to),
              language: part.language,
              info: part.info && leaf(h, reading, part.info, { from: part.from, to: part.info.to }),
              key,
              matches: reading.matches,
              background: place === "block" ? "surface" : "fill",
              className: "max-h-96",
            },
            [leaf(h, reading, part.body, part)],
          ),
        ),
      );
    } else {
      views.push(
        h.div
          .key(key)
          .attr("dir", "auto")
          .class("max-w-prose wrap-anywhere whitespace-pre-wrap")
          .children(written(h, reading, { from, to })),
      );
    }
  }

  closeGroup();

  return views;
}

export const FormattedPrompt = Html.component({
  name: "FormattedPrompt",
  props: Schema.Struct({
    body: Schema.String,
    text: SearchText,
    match: Schema.NullOr(FoundText),
    cut: Schema.Boolean,
    place: Schema.Literals(["prompt", "setup"]),
    wanted: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { body, text, match, cut, place, wanted } = h.props;
    const { phrase, matches, current } = findIn(body, { text, match });
    const reading = { source: body, matches, shown: new Set<number>(), cut };
    const parts = promptParts(body, { cut });

    const formatted = h.div
      .onMount(copySource({ source: body }))
      .class("space-y-3")
      .children(
        parts.length === 0
          ? h.p.class("text-ink-muted").children("Empty")
          : partsView(h, reading, parts, place),
      );

    return h.div
      .onMount(revealMatch({ wanted, text, current }))
      .children(reading.shown.size === matches.length ? formatted : recordedText(h, body, phrase));
  },
});
