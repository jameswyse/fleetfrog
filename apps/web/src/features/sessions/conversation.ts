import { Html } from "effect/ui/html";
import { ChevronRight, Split } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { dateAndTime, timeOfDay } from "#/ui/dateFormats.ts";
import { disclosureRow } from "#/ui/disclosureRow.ts";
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
import { senderName } from "./promptSender.ts";
import { SessionSteps } from "./SessionSteps.ts";
import { instant, sessionTitle } from "./sessionsView.ts";
import { ordinalOf } from "./sessionTurns.ts";

import type { View } from "effect/ui";

import type { SessionOrigin } from "#/app/routes.ts";
import type { HistoryTool, SessionId } from "@fleetfrog/protocol/domain/history";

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
      "relative grid size-7 place-items-center rounded-md text-ink-muted after:absolute after:inset-x-0 after:-inset-y-1 hover:bg-fill-hover hover:text-ink",
    )
    .children(Icon(h, Split, "size-3.5"));
}

function messageActions<M>(
  h: Html.H<M>,
  options: {
    readonly message: Message;
    readonly noun: "prompt" | "reply" | "note";
    readonly event: EventProps;
    readonly record: RecordFrom<M> | null;
  },
) {
  const { message, noun, event, record } = options;
  const { ordinal, text, length } = message;
  const { owner, session } = event;

  return [
    record !== null &&
      recordButton(h, {
        ordinal,
        label: `Record a decision from this ${noun}`,
        onPress: record(ordinal),
      }),
    CopyMessage(h, {
      key: String(ordinal),
      props: { label: `Copy ${noun}`, owner, session, ordinal, text, length },
    }),
  ];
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
    readonly name: View.Children<M, never>;
    readonly event: EventProps;
    readonly record: RecordFrom<M> | null;
  },
) {
  const { at, kind } = message;

  return h.div
    .key("heading")
    .class(
      "text-xs text-ink-muted " +
        (kind === "user" ? titleHeading : "mb-1 flex min-h-7 items-center gap-2 max-xs:flex-wrap"),
    )
    .children(
      name,
      h.span.class("whitespace-nowrap tabular-nums").children(timeOf(h, at)),
      h.span
        .class("-me-1.5 ms-auto inline-flex gap-1")
        .children(
          messageActions(h, { message, noun: kind === "user" ? "prompt" : "reply", event, record }),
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
    readonly tool: HistoryTool;
    readonly starter: typeof SessionId.Type | null;
    readonly sent: ListedPrompt | undefined;
    readonly within: SessionOrigin;
    readonly record: RecordFrom<M> | null;
  },
) {
  const { tool, starter, sent, within, record } = options;
  const agent = agentNames[tool];
  const from = sent?.sender?.kind === "agent" ? sent.sender.session : null;
  const sender = from?.session === starter ? null : from;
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
            name: [
              h.h2
                .key("name")
                .class(sender === null ? speaker : `shrink-0 ${speaker}`)
                .children(sent === undefined ? "You" : senderName(sent, tool)),
              sender !== null &&
                h.a
                  .key("sender")
                  .attrs({
                    href: AppRoute.Session.href({
                      params: { session: sender.session },
                      search: within,
                    }),
                    dir: "auto",
                  })
                  .class("min-w-0 truncate py-1 text-accent-text hover:underline")
                  .children(sessionTitle(sender)),
            ],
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
          .class("group/note flow-root text-[0.9375rem] leading-relaxed")
          .children(
            item === answer
              ? messageHeading(h, {
                  message,
                  name: [h.h3.key("name").class(speaker).children(agent)],
                  event,
                  record,
                })
              : [
                  h.h3.key("heading").class("sr-only").children(agent),
                  h.div
                    .key("copy")
                    .class(
                      "float-end -my-0.5 inline-flex gap-1 ms-2 -me-1.5 not-any-pointer-coarse:opacity-0 not-any-pointer-coarse:group-hover/note:opacity-100 not-any-pointer-coarse:focus-within:opacity-100",
                    )
                    .children(messageActions(h, { message, noun: "note", event, record })),
                ],
            h.div.key("text").children(messageText(h, message, event)),
          );
      }),
      sent?.replyOutcome &&
        h.p
          .key("reply-outcome")
          .class(
            "text-sm font-medium " +
              (sent.replyOutcome === "failed" ? "text-danger" : "text-ink-muted"),
          )
          .children(sent.replyOutcome === "failed" ? "Reply failed" : "Reply interrupted"),
    );
}
