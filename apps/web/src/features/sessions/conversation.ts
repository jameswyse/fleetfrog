import { Redacted } from "effect";
import { Html } from "effect/ui/html";

import { windowSize } from "@fleetfrog/protocol/domain/history";

import { EventText, type EventProps } from "./EventText.ts";
import { FormattedReply } from "./FormattedReply.ts";
import { highlighted } from "./highlighted.ts";
import { revealMatch } from "./revealMatch.ts";
import { SessionSteps } from "./SessionSteps.ts";
import { instant } from "./sessionsView.ts";

import type { Block, Message, Turn } from "./sessionTurns.ts";

export const conversationEvent = Html.ref("Session event", "div");

export const anchorClass = "scroll-mt-48 rounded-lg lg:scroll-mt-32 ";

const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function timeOf<M>(h: Html.H<M>, at: string | null, format = time) {
  const date = instant(at)?.epochMilliseconds;

  return (
    date !== undefined &&
    at !== null &&
    h.time.attrs({ datetime: at, title: full.format(date) }).children(format.format(date))
  );
}

function messageText<M>(h: Html.H<M>, message: Message, event: EventProps) {
  const { kind, ordinal, text: body } = message;
  const label = kind === "user" ? "Prompt" : "Reply";
  const wanted = event.target?.ordinal === ordinal;

  if (message.length > windowSize) {
    return EventText(h, { ...event, ordinal, label, kind });
  }

  return kind === "assistant"
    ? FormattedReply(h, { key: String(ordinal), props: { body, text: event.text, wanted } })
    : h.p
        .onMount(revealMatch({ wanted }))
        .attr("dir", "auto")
        .class("whitespace-pre-wrap")
        .children(highlighted(h, body, Redacted.value(event.text).trim()));
}

function anchor<M>(h: Html.H<M>, ordinal: number) {
  return h.div
    .key(String(ordinal))
    .ref(conversationEvent.at(ordinal))
    .attr("tabindex", "-1")
    .class(anchorClass);
}

function block<M>(h: Html.H<M>, item: Block, event: EventProps, agent: string) {
  if (item.kind === "message") {
    return anchor(h, item.message.ordinal)
      .class("max-w-prose text-[0.9375rem] leading-relaxed")
      .children(h.h3.class("sr-only").children(agent), messageText(h, item.message, event));
  }

  const { steps } = item;

  return anchor(h, steps[0].ordinal).children(
    SessionSteps(h, { key: String(steps[0].ordinal), props: { ...event, steps } }),
  );
}

export function conversationTurn<M>(
  h: Html.H<M>,
  { start, prompt, blocks }: Turn,
  event: EventProps,
  agent: string,
) {
  return h.section
    .key(`turn-${start}`)
    .class("space-y-3")
    .children(
      prompt !== null &&
        anchor(h, prompt.ordinal)
          .class("border border-line bg-surface px-4 py-3")
          .children(
            h.div
              .class("mb-1 flex items-baseline justify-between gap-3")
              .children(
                h.h2.class("text-[0.8125rem] font-semibold text-ink-muted").children("You"),
                h.span.class("text-xs text-ink-muted tabular-nums").children(timeOf(h, prompt.at)),
              ),
            h.div
              .class("max-w-prose text-[0.9375rem] leading-relaxed")
              .children(messageText(h, prompt, event)),
          ),
      blocks.map((item) => block(h, item, event, agent)),
    );
}
