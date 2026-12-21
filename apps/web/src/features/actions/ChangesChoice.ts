import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { TriangleAlert } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { actionTiers } from "@fleetfrog/protocol/domain/action";
import { mayRun } from "@fleetfrog/protocol/domain/user";

import { machineBlocker } from "./actionAvailability.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { SessionState } from "#/rpc/SessionService.ts";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export const ChangesHandling = Schema.Literals(["Stash", "Discard"]);
export type ChangesHandling = typeof ChangesHandling.Type;

export function discardOption(
  result: AsyncResult.AsyncResult<SessionState>,
  machine: Machine,
  unavailable: string | null,
) {
  const offered =
    AsyncResult.isSuccess(result) &&
    (result.value._tag === "Open" ||
      (result.value._tag === "SignedIn" && mayRun(result.value.user.role, actionTiers.Discard)));

  const blocked = machineBlocker(machine, "Discard") ?? unavailable;

  return { offered, blocked, allowed: offered && blocked === null };
}

export function DiscardWarning<M>(h: Html.H<M>) {
  return h.p
    .class("flex items-start gap-2 rounded-md border border-danger/40 bg-danger-soft px-3 py-2")
    .children(
      Icon(h, TriangleAlert, "mt-0.5 text-danger"),
      h.span(
        "Discarded changes go to Cleanup → Trash. Until the Trash is emptied, you can restore them from there as a stash and bring it back with ",
        h.code.class("font-mono").children("git stash pop --index 'stash@{n}'"),
        ", using its number in ",
        h.code.class("font-mono").children("git stash list"),
        ". After that, they're gone for good.",
      ),
    );
}

export function ChangesChoice<M>(
  h: Html.H<M>,
  options: {
    value: ChangesHandling;
    onChange: (value: ChangesHandling) => M;
    stash: View.Children<M, never>;
    discard: string;
    offered: boolean;
    blocked: string | null;
  },
) {
  if (!options.offered) {
    return h.p(options.stash);
  }

  const { blocked } = options;

  const choices = [
    { value: "Stash", label: "Stash them", detail: options.stash, disabled: false },
    {
      value: "Discard",
      label: "Discard them",
      detail: blocked === null ? options.discard : `Not available: ${blocked}.`,
      disabled: blocked !== null,
    },
  ] as const;

  return h.fieldset.class("min-w-0 space-y-1.5").children(
    h.legend.class("mb-2 font-medium").children("What happens to the changes"),
    choices.map((choice) =>
      h.label
        .class(
          "flex cursor-pointer items-start gap-2.5 rounded-md border border-line px-3 py-2 has-checked:border-accent has-checked:bg-accent-soft has-disabled:cursor-not-allowed has-disabled:opacity-60",
        )
        .children(
          h.input
            .attrs({ type: "radio", name: "changes", value: choice.value })
            .checked(options.value === choice.value)
            .disabled(choice.disabled)
            .on("change", options.onChange(choice.value))
            .class("mt-0.5 size-4 shrink-0 accent-accent"),
          h.span
            .class("grid gap-0.5")
            .children(
              h.span.class("font-medium").children(choice.label),
              h.span.class("text-ink-muted").children(choice.detail),
            ),
        ),
    ),
    options.value === "Discard" && DiscardWarning(h),
  );
}
