import { Array, Redacted, Schema, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button, Spinner } from "#/ui/Button.ts";
import { LineLoading } from "#/ui/Loading.ts";
import { Count } from "@fleetfrog/protocol/domain/count";
import { SessionId, windowSize } from "@fleetfrog/protocol/domain/history";

import { FormattedReply } from "./FormattedReply.ts";
import { highlighted, markedAt } from "./highlighted.ts";
import { FormattedPrompt } from "./prompt/FormattedPrompt.ts";
import { revealMatch } from "./revealMatch.ts";
import { ReadEvent, SearchText } from "./sessionQueries.ts";
import { ToolInput, toolOutput } from "./ToolText.ts";

const Message = UiSchema.TaggedEnum({
  RequestedMore: {},
  RequestedStart: {},
  Targeted: { from: Count },
});

const TextKind = Schema.Literals(["user", "assistant", "setup", "input", "output"]);

const Opening = Schema.Struct({ body: Schema.String, length: Count });

const Target = Schema.Struct({ ordinal: Count, offset: Schema.NullOr(Count) });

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
            "min-h-8 max-w-full rounded-md border border-line bg-fill px-2 font-mono text-base text-ink sm:text-xs",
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
    match: Schema.NullOr(Count),
    from: Schema.NullOr(Count),
    label: Schema.String,
    kind: TextKind,
    opening: Schema.NullOr(Opening),
  }),
  model: Schema.Struct({ start: Count }),
  message: Message,
  queries: {
    event: {
      query: ReadEvent,
      args: ({ model, props: { owner, purges, session, ordinal } }) => ({
        owner,
        purges,
        session,
        ordinal,
        start: model.start,
      }),
    },
  },
})
  .make({
    init: ({ props }) => ({ start: props.from ?? 0 }),
    onPropsChange: ({ from }, previous) =>
      from === null || from === previous.from ? undefined : Message.Targeted({ from }),
    update: {
      RequestedMore: ($) => $.loadMore("event"),
      RequestedStart: () => ({ start: 0 }),
      Targeted: (_$, { from }) => ({ start: from }),
    },
    view: (h, model) => {
      const { match, from, label, kind, text, opening } = h.props;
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

      const wanted = start === from;
      const phrase = Redacted.value(text).trim();
      const left = length - start - pages.length * windowSize;
      const cut = left > 0;

      const plain = () =>
        phrase === "" && match ? markedAt(h, body, match - start) : highlighted(h, body, phrase);

      const content = () => {
        if (body === "") {
          return h.p.class("text-ink-muted").children("Empty");
        }

        const recorded = start > 0 || length > windowSize || (phrase === "" && match !== null);

        if (kind === "output" || (kind === "input" && recorded)) {
          return toolOutput(h, { label, text: body, content: plain() }).onMount(
            revealMatch({ wanted }),
          );
        }

        if (start > 0) {
          return h.p
            .onMount(revealMatch({ wanted }))
            .attr("dir", "auto")
            .class("wrap-anywhere whitespace-pre-wrap")
            .children(plain());
        }

        switch (kind) {
          case "assistant":
            return FormattedReply(h, { props: { body, text, wanted } });
          case "input":
            return ToolInput(h, { props: { body, text, wanted } });
          case "user":
          case "setup":
            return FormattedPrompt(h, {
              props: {
                body,
                text,
                match,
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

      return h.div.class("space-y-2").children(
        start > 0 &&
          Button(h, { size: "compact", onPress: Message.RequestedStart() }).children(
            "Show from the start",
          ),
        content(),
        more._tag !== "End" &&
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
  const match = wanted ? target.offset : null;
  const reached = match !== null && match > windowSize / 2 ? match - matchLeadIn : 0;
  const from = wanted ? reached : null;

  return EventWindows(h, {
    key: String(options.ordinal),
    props: { ...options, opening, match, from },
  });
}
