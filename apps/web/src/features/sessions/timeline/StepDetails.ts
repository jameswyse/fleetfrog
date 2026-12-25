import { X } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";

import { numbered } from "../eventPlace.ts";
import { EventText, type EventProps } from "../EventText.ts";
import { describeToolFailure } from "../stepLabels.ts";
import { describeRow, rowColors, rowName, rowSummary } from "./timelineLabels.ts";
import { ordinalOf, type TimelineRow } from "./timelineRows.ts";

import type { Html } from "effect/ui/html";

import type { SessionId } from "@fleetfrog/protocol/domain/history";

import type { OpenedFrom } from "../../projects/openedFrom.ts";

function recordedText<M>(
  h: Html.H<M>,
  event: EventProps,
  options: {
    readonly ordinal: number;
    readonly label: string;
    readonly kind: "assistant" | "input" | "output" | "setup";
  },
) {
  return h.div
    .key(`${options.label}-${options.ordinal}`)
    .class("min-w-0 space-y-1")
    .children(
      h.h4.class("text-xs font-medium text-ink-muted").children(options.label),
      EventText(h, { ...event, ...options }),
    );
}

function missing<M>(h: Html.H<M>, text: string) {
  return h.p.key("missing").class("text-ink-muted").children(text);
}

function recorded<M>(h: Html.H<M>, { item }: TimelineRow, event: EventProps) {
  switch (item.kind) {
    case "reply":
      return item.texts.length === 0
        ? [missing(h, "No text recorded for this reply.")]
        : item.texts.map((ordinal) =>
            recordedText(h, event, { ordinal, label: "Reply", kind: "assistant" }),
          );
    case "tool":
      return [
        recordedText(h, event, { ordinal: item.ordinal, label: "Input", kind: "input" }),
        item.result === null
          ? missing(h, "No output recorded during this prompt.")
          : recordedText(h, event, { ordinal: item.result, label: "Output", kind: "output" }),
      ];
    case "subagent":
      return [];
    case "compaction":
      return [
        item.hasSummary
          ? recordedText(h, event, { ordinal: item.ordinal, label: "Summary", kind: "setup" })
          : missing(h, "No summary recorded."),
      ];

    default: {
      const _exhaustive: never = item;

      return _exhaustive;
    }
  }
}

const timingNotes = {
  reply:
    "Agents don’t record when a reply starts, so its time is counted from the end of the step before it.",
  tool: "The time includes any wait for your approval.",
  subagent: "The time and cost include the subagents it started.",
  compaction: null,
} satisfies Record<TimelineRow["item"]["kind"], string | null>;

export function StepDetails<M>(
  h: Html.H<M>,
  {
    row,
    opened,
    numbering,
    within,
    event,
    onClose,
  }: {
    readonly row: TimelineRow;
    readonly opened: typeof SessionId.Type;
    readonly numbering: number;
    readonly within: OpenedFrom;
    readonly event: Omit<EventProps, "session" | "target">;
    readonly onClose: M;
  },
) {
  const { item, place } = row;
  const { session } = place;
  const summary = rowSummary(row);
  const note = timingNotes[item.kind];

  const at = ordinalOf(place.step);

  return h.section
    .key("details:" + row.key)
    .attr("aria-labelledby", "step-details")
    .on("keydown", ({ key }) => (key === "Escape" ? onClose : undefined), { preventDefault: true })
    .class(
      "[container-type:size] sticky bottom-4 z-[2] flex h-(--details) flex-col overflow-y-auto overscroll-contain rounded-lg border border-line bg-surface shadow-lg",
    )
    .children(
      h.div.class("flex items-start gap-2 border-b border-line py-2 ps-4 pe-2").children(
        h.div.class("min-w-0 flex-1 space-y-1 py-1").children(
          h.h3
            .attr("id", "step-details")
            .class("flex min-w-0 items-center gap-2 font-semibold max-xs:flex-wrap")
            .children(
              h.span
                .attr("aria-hidden", "true")
                .class("size-2.5 shrink-0 rounded-xs " + rowColors[item.kind].swatch),
              h.span
                .class("max-w-[60%] shrink-0 truncate max-xs:max-w-full")
                .children(rowName(row)),
              summary !== null &&
                item.kind !== "reply" &&
                h.span
                  .attr("dir", "auto")
                  .class("min-w-0 truncate font-normal text-ink-muted max-xs:line-clamp-4")
                  .children(summary),
            ),
          h.p
            .class("flex flex-wrap gap-x-3 gap-y-0.5 text-[0.8125rem] text-ink-muted tabular-nums")
            .children(
              item.kind === "tool" &&
                item.failure !== null &&
                h.span
                  .key("failure")
                  .class("font-semibold text-danger")
                  .children(describeToolFailure(item.failure)),
              describeRow(row).map((fact) => h.span.key(fact).children(fact)),
            ),
          h.a
            .attr(
              "href",
              AppRoute.Session.href({
                params: { session },
                search: { ...within, at, ...(session === opened && numbered(numbering)) },
              }),
            )
            .class(
              "inline-flex min-h-6 items-center text-[0.8125rem] font-medium text-accent-text underline underline-offset-2 hover:decoration-2",
            )
            .children(
              session === opened ? "Open in conversation" : "Open in the subagent’s conversation",
            ),
        ),
        h.button
          .attrs({ type: "button", "aria-label": "Close details", title: "Close details" })
          .on("click", onClose)
          .class(
            "grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink",
          )
          .children(Icon(h, X)),
      ),
      h.div
        .attrs({ tabindex: "0", role: "region", "aria-label": "Step contents" })
        .class(
          "min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain rounded-b-lg px-4 py-3 focus-visible:-outline-offset-2 max-xs:flex-none max-xs:overflow-visible [@container(height<13.5rem)]:flex-none [@container(height<13.5rem)]:overflow-visible [&_pre]:max-h-none",
        )
        .children(
          note !== null && h.p.class("text-xs text-ink-muted").children(note),
          h.div
            .class(
              item.kind === "tool"
                ? "grid gap-x-4 gap-y-3 @3xl:grid-cols-2"
                : "max-w-prose space-y-3",
            )
            .children(recorded(h, row, { ...event, session, target: null })),
        ),
    );
}
