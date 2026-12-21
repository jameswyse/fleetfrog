import { Spinner } from "#/ui/Button.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

import { describeActiveRun, describeOutcome } from "./actionCopy.ts";

import type { Html } from "effect/ui/html";

import type { OutcomeKind } from "@fleetfrog/protocol/domain/action";
import type { ActionRun } from "@fleetfrog/protocol/domain/activity";

const outcomeTones = {
  Succeeded: "text-clean",
  Failed: "text-danger",
  Skipped: "text-changes",
  Cancelled: "text-ink-muted",
  Interrupted: "text-changes",
  MachineOffline: "text-ink-muted",
} satisfies Record<OutcomeKind, string>;

export function RunStateText<M>(h: Html.H<M>, { run }: { readonly run: ActionRun }) {
  const { state } = run;

  if (state._tag !== "Finished") {
    return h.span
      .class("flex min-w-0 items-center gap-1.5 text-sync")
      .children(Spinner(h), h.span.class("truncate").children(describeActiveRun(run)));
  }

  const { summary, detail } = describeOutcome(state.outcome);

  return h.span
    .class("min-w-0")
    .children(
      h.span.class(`font-medium ${outcomeTones[state.outcome._tag]}`).children(summary),
      detail !== null && h.span.class("break-words").children(": ", detail),
      h.span
        .class("text-ink-muted")
        .children(" · ", RelativeTime(h, { key: run.id, props: { at: state.finishedAt } })),
    );
}
