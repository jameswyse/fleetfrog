import { Html } from "effect/ui/html";
import { ChevronRight, Split } from "lucide";

import { dateAndTime, timeOfDay } from "#/ui/dateFormats.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { titleHeading, unclippedBody } from "#/ui/sectionBand.ts";
import { windowSize } from "@fleetfrog/protocol/domain/history";

import { CompactionMarker } from "./CompactionMarker.ts";
import { CopyMessage } from "./CopyMessage.ts";
import { EventText, type EventProps } from "./EventText.ts";
import { FormattedReply } from "./FormattedReply.ts";
import { startedLinks } from "./outline/startedLinks.ts";
import { FormattedPrompt } from "./prompt/FormattedPrompt.ts";
import { disclosureRow, SessionSteps } from "./SessionSteps.ts";
import { instant } from "./sessionsView.ts";
import { ordinalOf } from "./sessionTurns.ts";

import type { View } from "effect/ui";

import type { SessionOrigin } from "#/app/routes.ts";

import type { ListedPrompt } from "./outline/promptDays.ts";
import type { Message, Turn } from "./sessionTurns.ts";

export const conversationEvent = Html.ref("Session event", "div");
export const conversationEvents = "section > [tabindex='-1']";

const anchorClass = "scroll-mt-32 rounded-xl ";

export function timeOf<M>(h: Html.H<M>, at: string | null, format = timeOfDay) {
  const date = instant(at)?.epochMilliseconds;

  return (
    date !== undefined &&
    at !== null &&
    h.time.attrs({ datetime: at, title: dateAndTime.format(date) }).children(format.format(date))
  );
}

function messageText<M>(h: Html.H<M>, message: Message, event: EventProps) {
  const { kind, ordinal, text: body, length } = message;
  const label = kind === "user" ? "Prompt" : "Reply";
  const { text, target } = event;
  const wanted = target?.ordinal === ordinal;
  const match = wanted ? target.match : null;
  const key = String(ordinal);

  if (length > windowSize) {
    return EventText(h, { ...event, ordinal, label, kind, opening: { body, length } });
  }

  return kind === "assistant"
    ? FormattedReply(h, { key, props: { body, text, match, wanted } })
    : FormattedPrompt(h, {
        key,
        props: {
          body,
          text,
          match,
          cut: false,
          place: "prompt",
          wanted,
        },
      });
}

type RecordFrom<M> = (ordinal: number) => M;

export const recordDecision = Html.ref("Record decision", "button");

function recordButton<M>(
  h: Html.H<M>,
  options: { readonly ordinal: number; readonly label: string; readonly onPress: M },
) {
  const { ordinal, label, onPress } = options;

  return h.button
    .key(`record-${ordinal}`)
    .ref(recordDecision.at(ordinal))
    .attrs({ type: "button", "aria-label": label, title: label })
    .on("click", () => onPress)
    .class(
      "relative grid size-7 place-items-center rounded-md text-ink-muted after:absolute after:-inset-y-1 hover:bg-fill-hover hover:text-ink",
    )
    .children(Icon(h, Split, "size-3.5"));
}

function messageHeading<M>(
  h: Html.H<M>,
  {
    message,
    name,
    event,
    record,
  }: {
    readonly message: Message;
    readonly name: View.Content<M>;
    readonly event: EventProps;
    readonly record: RecordFrom<M> | null;
  },
) {
  const { ordinal, text, length, at, kind } = message;
  const { owner, session } = event;

  return h.div
    .key("heading")
    .class(
      "text-xs text-ink-muted " +
        (kind === "user" ? titleHeading : "mb-1 flex min-h-7 items-center gap-2 max-xs:flex-wrap"),
    )
    .children(
      name,
      h.span.class("tabular-nums").children(timeOf(h, at)),
      h.span.class("-me-1.5 ms-auto inline-flex gap-1").children(
        record !== null &&
          recordButton(h, {
            ordinal,
            label: `Record a decision from this ${kind === "user" ? "prompt" : "reply"}`,
            onPress: record(ordinal),
          }),
        CopyMessage(h, {
          key: String(ordinal),
          props: {
            label: kind === "user" ? "Copy prompt" : "Copy reply",
            owner,
            session,
            ordinal,
            text,
            length,
          },
        }),
      ),
    );
}

const speaker = "text-[0.8125rem] font-semibold text-ink";

function anchor<M>(h: Html.H<M>, ordinal: number) {
  return h.div
    .key(String(ordinal))
    .ref(conversationEvent.at(ordinal))
    .attr("tabindex", "-1")
    .class(anchorClass);
}

export function conversationTurn<M>(
  h: Html.H<M>,
  { start, prompt, blocks }: Turn,
  event: EventProps,
  options: {
    readonly agent: string;
    readonly sent: ListedPrompt | undefined;
    readonly within: SessionOrigin;
    readonly record: RecordFrom<M> | null;
  },
) {
  const { agent, sent, within, record } = options;
  const started = sent?.started ?? [];
  const answer = blocks.at(-1);

  return h.section
    .key(`turn-${start}`)
    .class("space-y-3")
    .children(
      prompt !== null &&
        anchor(h, prompt.ordinal).children(
          messageHeading(h, {
            message: prompt,
            name: h.h2.class(speaker).children(sent?.fromAgent ? "From an agent" : "You"),
            event,
            record,
          }),
          h.div
            .key("text")
            .class(unclippedBody + " px-4 py-3 text-[0.9375rem] leading-relaxed")
            .children(messageText(h, prompt, event)),
        ),
      started.length > 0 &&
        h.details
          .key("started")
          .class("group/list")
          .children(
            h.summary
              .class("-ms-2 cursor-pointer list-none text-ink-muted " + disclosureRow)
              .children(
                Icon(
                  h,
                  ChevronRight,
                  "size-4 shrink-0 group-open/list:rotate-90 rtl:group-[:not([open])]/list:-scale-x-100",
                ),
                `Started ${plural(started.length, "session")}`,
              ),
            h.ul
              .class("mt-1 max-h-80 overflow-y-auto rounded-lg border border-line bg-surface p-1")
              .children(startedLinks(h, started, { search: within })),
          ),
      blocks.map((item) => {
        const ordinal = ordinalOf(item);

        if (item.kind === "steps") {
          return anchor(h, ordinal)
            .attr("data-through", String(item.steps.at(-1)?.ordinal))
            .children(
              SessionSteps(h, { key: String(ordinal), props: { ...event, steps: item.steps } }),
            );
        }

        if (item.kind === "compaction") {
          return anchor(h, ordinal).children(
            CompactionMarker(h, {
              key: String(ordinal),
              props: { ...event, compaction: item.compaction },
            }),
          );
        }

        const { message } = item;

        return anchor(h, ordinal)
          .class("text-[0.9375rem] leading-relaxed")
          .children(
            item === answer
              ? messageHeading(h, {
                  message,
                  name: h.h3.class(speaker).children(agent),
                  event,
                  record,
                })
              : h.h3.key("heading").class("sr-only").children(agent),
            h.div.key("text").children(messageText(h, message, event)),
          );
      }),
    );
}
