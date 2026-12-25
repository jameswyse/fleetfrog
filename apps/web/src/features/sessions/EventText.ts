import { Array, Equal, Schema, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { focusNewRows } from "#/ui/focusNewRows.ts";
import { LineLoading } from "#/ui/Loading.ts";
import { Count } from "@fleetfrog/protocol/domain/count";
import {
  largestWindow,
  maxSearchLength,
  SessionId,
  windowSize,
} from "@fleetfrog/protocol/domain/history";
import { opensWithSetup } from "@fleetfrog/protocol/transcript/personWords";

import { FormattedReply } from "./FormattedReply.ts";
import { findIn, highlighted, recordedText } from "./highlighted.ts";
import { FormattedPrompt } from "./prompt/FormattedPrompt.ts";
import { revealMatch } from "./revealMatch.ts";
import { FoundText, lengthOf, ReadEvent, SearchText } from "./sessionQueries.ts";
import { ToolInput, toolOutput } from "./tool/ToolInput.ts";

const Message = UiSchema.TaggedEnum({
  Loaded: {},
  RequestedMore: {},
  RequestedStart: {},
  Targeted: {},
});

const TextKind = Schema.Literals(["user", "assistant", "setup", "input", "output"]);

const Opening = Schema.Struct({ body: Schema.String, length: Count });

const Target = Schema.Struct({ ordinal: Count, match: Schema.NullOr(FoundText) });

export const eventProps = {
  owner: Schema.String,
  purges: Count,
  session: SessionId,
  text: SearchText,
  target: Schema.NullOr(Target),
};

const EventProps = Schema.Struct(eventProps);
export type EventProps = typeof EventProps.Type;

const matchLeadIn = 200;

const sizeFor = (kind: typeof TextKind.Type) => (kind === "input" ? largestWindow : windowSize);

const matchEnd = (
  match: FoundText,
  text: typeof SearchText.Type,
  { unknownLength }: { readonly unknownLength: number },
) => match.offset + (lengthOf(text) || (match.length ?? unknownLength));

function windowFor(match: FoundText | null, text: typeof SearchText.Type, size: number) {
  return match !== null && matchEnd(match, text, { unknownLength: maxSearchLength }) > size
    ? match.offset - matchLeadIn
    : 0;
}

function holds(
  { start, loaded }: { readonly start: number; readonly loaded: number },
  match: FoundText | null,
  text: typeof SearchText.Type,
) {
  if (match === null) {
    return start === 0;
  }

  return match.offset >= start && matchEnd(match, text, { unknownLength: 1 }) <= start + loaded;
}

function executorReferences<M>(h: Html.H<M>, ids: ReadonlyArray<string>) {
  return h.div
    .key("references")
    .class("flex flex-wrap items-center gap-2 text-[0.8125rem] text-ink-muted")
    .children(
      "Search Executor Activity for",
      ids.map((id, index) =>
        h.input
          .key(id)
          .attrs({
            type: "text",
            readonly: "",
            dir: "ltr",
            spellcheck: "false",
            translate: "no",
            "aria-label": `Executor call reference ${index + 1}`,
          })
          .class(
            "min-h-8 max-w-full rounded-md border border-line bg-fill px-2 font-mono text-xs text-ink",
          )
          .value(id),
      ),
    );
}

const EventWindows = Html.component({
  name: "EventWindows",
  props: Schema.Struct({
    ...Struct.omit(eventProps, ["target"]),
    ordinal: Count,
    match: Schema.NullOr(FoundText),
    wanted: Schema.Boolean,
    label: Schema.String,
    kind: TextKind,
    opening: Schema.NullOr(Opening),
  }),
  model: Schema.Struct({ start: Count }),
  message: Message,
  queries: {
    event: {
      query: ReadEvent,
      args: ({ model, props: { owner, purges, session, ordinal, kind } }) => ({
        owner,
        purges,
        session,
        ordinal,
        start: model.start,
        size: sizeFor(kind),
      }),
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting ? Message.Loaded() : undefined,
    },
  },
})
  .make({
    init: ({ props }) => ({ start: windowFor(props.match, props.text, sizeFor(props.kind)) }),
    onPropsChange: ({ wanted, match, text }, previous) => {
      const stays =
        previous.wanted &&
        (match === null ||
          (Equal.equals(match, previous.match) && Equal.equals(text, previous.text)));

      return wanted && !stays ? Message.Targeted() : undefined;
    },
    update: {
      Loaded: ($) => {
        const event = loadedValue($.queries.event);
        const [opening, ...later] = event?.pages ?? [];

        return $.props.kind === "user" &&
          $.model.start === 0 &&
          opening !== undefined &&
          later.length === 0 &&
          event?.more._tag === "Available" &&
          opensWithSetup(opening.body)
          ? $.loadMore("event")
          : $.model;
      },
      RequestedMore: ($) => $.loadMore("event"),
      RequestedStart: () => ({ start: 0 }),
      Targeted: ($) => {
        const { match, text, kind } = $.props;
        const { start } = $.model;
        const size = sizeFor(kind);
        const loaded = (loadedValue($.queries.event)?.pages.length ?? 0) * size;

        return holds({ start, loaded }, match, text)
          ? $.model
          : { start: windowFor(match, text, size) };
      },
    },
    view: (h, model) => {
      const { match, label, kind, text, opening } = h.props;
      const { event } = h.queries;

      if (AsyncResult.isFailure(event)) {
        return h.p
          .attr("role", "alert")
          .class("text-sm text-danger")
          .children(`Couldn’t load the ${label.toLowerCase()}. Close it and open it again.`);
      }

      const loaded = AsyncResult.isSuccess(event) ? event.value : null;

      if (loaded === null && (opening === null || model.start > 0)) {
        return h.p
          .attr("role", "status")
          .class("text-sm text-ink-muted")
          .children(LineLoading(h, "Loading…"));
      }

      const pages = loaded?.pages ?? [{ ...(opening ?? { body: "", length: 0 }), offset: 0 }];
      const more = loaded?.more ?? { _tag: "Loading" as const };
      const { length, offset: start } = pages[0] ?? { length: 0, offset: 0 };
      const body = pages.map((page) => page.body).join("");

      const ids = [...new Set(loaded?.pages.flatMap(({ executorCalls = [] }) => executorCalls))];

      const size = sizeFor(kind);
      const shown = pages.length * size;
      const wanted = h.props.wanted && holds({ start, loaded: shown }, match, text);
      const place = wanted && match !== null ? { ...match, offset: match.offset - start } : null;
      const { phrase, current } = findIn(body, { text, match: place });
      const reveal = () => revealMatch({ wanted, text, current });
      const left = length - start - shown;
      const cut = left > 0;

      const content = () => {
        if (body === "") {
          return h.p.class("text-ink-muted").children("Empty");
        }

        const recorded = start > 0 || length > size;

        if (kind === "output" || (kind === "input" && recorded)) {
          return toolOutput(h, {
            label,
            text: body,
            content: highlighted(h, body, phrase),
          }).onMount(reveal());
        }

        if (start > 0) {
          return recordedText(h, body, phrase).onMount(reveal());
        }

        switch (kind) {
          case "assistant":
            return FormattedReply(h, { props: { body, text, match: place, wanted } });
          case "input":
            return ToolInput(h, {
              props: {
                body,
                text,
                match: place,
                wanted,
                editedLine: loaded?.pages[0]?.editedLine ?? null,
              },
            });
          case "user":
          case "setup":
            return FormattedPrompt(h, {
              props: {
                body,
                text,
                match: place,
                cut,
                wanted,
                place: kind === "user" ? "prompt" : "setup",
              },
            });

          default: {
            const _exhaustive: never = kind;

            return _exhaustive;
          }
        }
      };

      return h.div
        .attr("tabindex", "-1")
        .class("space-y-2")
        .children(
          start > 0 &&
            Button(h, { size: "compact", onPress: Message.RequestedStart() }).children(
              "Show from the start",
            ),
          content(),
          more._tag !== "End" &&
            h.div
              .key("more")
              .onMount(focusNewRows({ rows: ":scope > [role='region']" }))
              .children(
                Button(h, {
                  size: "compact",
                  disabled: more._tag === "Loading",
                  focusableWhenDisabled: true,
                  onPress: Message.RequestedMore(),
                }).children(
                  more._tag === "Loading" && Spinner(h),
                  more._tag === "Failed"
                    ? "Couldn’t load more. Try again"
                    : `Show more, ${left.toLocaleString()} characters left`,
                ),
              ),
          Array.isReadonlyArrayNonEmpty(ids) && executorReferences(h, ids),
        );
    },
  })
  .pipe(Component.provide(ReadEvent.layer));

export function EventText<M>(
  h: Html.H<M>,
  {
    target,
    opening = null,
    ...options
  }: EventProps & {
    readonly ordinal: number;
    readonly label: string;
    readonly kind: typeof TextKind.Type;
    readonly opening?: typeof Opening.Type | null;
  },
) {
  const wanted = target?.ordinal === options.ordinal;
  const match = wanted ? target.match : null;

  return EventWindows(h, {
    key: String(options.ordinal),
    props: { ...options, opening, match, wanted },
  });
}
