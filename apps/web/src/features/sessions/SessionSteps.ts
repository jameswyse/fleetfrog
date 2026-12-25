import { Equal, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronRight } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { Count } from "@fleetfrog/protocol/domain/count";
import { ConversationEntry } from "@fleetfrog/protocol/domain/history";

import { toggled } from "../overview/overviewMenus.ts";
import { eventProps, EventText } from "./EventText.ts";
import { shows, type Step } from "./sessionTurns.ts";
import { failedCallsMark, toolFailureMark } from "./stepLabels.ts";

const Message = UiSchema.TaggedEnum({
  Toggled: {},
  ToggledStep: { ordinal: Count },
  Targeted: {},
});

const isStep = (entry: ConversationEntry): entry is Step =>
  entry.kind === "call" || entry.kind === "result" || entry.kind === "setup";

const isFailed = (step: Step) =>
  step.kind === "call" &&
  (step.failure?.outcome === "failed" || step.failure?.outcome === "timed-out");

function targeted(
  steps: ReadonlyArray<ConversationEntry>,
  target: { readonly ordinal: number } | null,
) {
  return target === null
    ? undefined
    : steps.filter(isStep).find((step) => shows(step, target.ordinal))?.ordinal;
}

export const disclosureRow =
  "flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-start text-sm max-xs:flex-wrap max-xs:gap-y-0 max-xs:py-1 hover:bg-surface-raised";

export function chevron<M>(h: Html.H<M>, open: boolean) {
  return Icon(
    h,
    ChevronRight,
    "size-4 shrink-0 text-ink-muted " + (open ? "rotate-90" : "rtl:-scale-x-100"),
  );
}

function stepName(step: Step) {
  switch (step.kind) {
    case "call":
      return step.name;
    case "result":
      return "Output without its call";
    case "setup":
      return "Setup text";

    default: {
      const _exhaustive: never = step;

      return _exhaustive;
    }
  }
}

function toolNames(steps: ReadonlyArray<Step>) {
  const uses = new Map<string, number>();

  for (const step of steps) {
    if (step.kind === "call") {
      uses.set(step.name, (uses.get(step.name) ?? 0) + 1);
    }
  }

  return Array.from(uses, ([name, count]) => (count === 1 ? name : `${name} × ${count}`)).join(
    ", ",
  );
}

export const SessionSteps = Html.component({
  name: "SessionSteps",
  props: Schema.Struct({
    ...eventProps,
    steps: Schema.Array(ConversationEntry),
  }),
  model: Schema.Struct({ open: Schema.Boolean, shown: Schema.Array(Count) }),
  message: Message,
}).make({
  init: ({ props }) => {
    const found = targeted(props.steps, props.target);

    return { open: found !== undefined, shown: found === undefined ? [] : [found] };
  },
  onPropsChange: ({ steps, target }, previous) =>
    target !== null &&
    !Equal.equals(target, previous.target) &&
    targeted(steps, target) !== undefined
      ? Message.Targeted()
      : undefined,
  update: {
    Toggled: ($) => $.evolve({ open: !$.model.open }),
    ToggledStep: ($, { ordinal }) =>
      $.evolve({
        shown: (shown) => toggled(shown, ordinal, !shown.includes(ordinal)),
      }),
    Targeted: ($) => {
      const found = targeted($.props.steps, $.props.target);

      return found === undefined
        ? $.model
        : $.evolve({
            open: true,
            shown: (shown) => (shown.includes(found) ? shown : [...shown, found]),
          });
    },
  },
  view: (h, { open, shown }) => {
    const { steps: _, ...event } = h.props;
    const steps = h.props.steps.filter(isStep);
    const failed = steps.filter(isFailed).length;

    const body = (ordinal: number, label: string, kind: "input" | "output" | "setup") =>
      h.div
        .key(label)
        .class("space-y-1")
        .children(
          h.p.class("text-xs font-medium text-ink-muted").children(label),
          EventText(h, { ...event, ordinal, label, kind }),
        );

    return h.div.children(
      h.button
        .attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
        .on("click", Message.Toggled())
        .class("-ms-2 text-ink-muted " + disclosureRow)
        .children(
          chevron(h, open),
          h.span
            .class("shrink-0")
            .children(steps[0]?.kind === "setup" ? "Setup" : plural(steps.length, "tool call")),
          failed > 0 && failedCallsMark(h, failed),
          !open &&
            h.span
              .attr("dir", "ltr")
              .class("min-w-0 truncate text-[0.8125rem]")
              .children(toolNames(steps)),
        ),
      open &&
        h.ol.class("mt-1 divide-y divide-line rounded-lg border border-line bg-surface").children(
          steps.map((step) => {
            const { ordinal } = step;
            const expanded = shown.includes(ordinal);

            return h.li
              .key(String(ordinal))
              .class("p-1")
              .children(
                h.button
                  .attrs({ type: "button", "aria-expanded": expanded ? "true" : "false" })
                  .on("click", Message.ToggledStep({ ordinal }))
                  .class(disclosureRow)
                  .children(
                    chevron(h, expanded),
                    h.span.class("shrink-0 font-medium").children(stepName(step)),
                    step.kind === "call" &&
                      step.failure !== null &&
                      toolFailureMark(h, step.failure),
                    step.kind === "call" &&
                      h.span
                        .attr("dir", "ltr")
                        .class("min-w-0 truncate font-mono text-[0.8125rem] text-ink-muted")
                        .children(step.summary),
                  ),
                expanded &&
                  h.div
                    .class("space-y-3 px-2 pt-1 pb-2 sm:ps-8")
                    .children(
                      ...(step.kind === "call"
                        ? [
                            body(ordinal, "Input", "input"),
                            step.result === null
                              ? h.p
                                  .key("missing")
                                  .class("text-sm text-ink-muted")
                                  .children("No output recorded for this call.")
                              : body(step.result, "Output", "output"),
                          ]
                        : [
                            step.kind === "setup"
                              ? body(ordinal, "Setup text", "setup")
                              : body(ordinal, "Output", "output"),
                          ]),
                    ),
              );
          }),
        ),
    );
  },
});
