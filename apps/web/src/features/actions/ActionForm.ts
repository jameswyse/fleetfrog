import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Checkout, GitStatus } from "@fleetfrog/protocol/domain/checkout";
import { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

import { batchResults } from "./StartBatch.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export const CheckoutActionProps = Schema.Struct({
  repository: Repository,
  machine: Machine,
  checkout: Checkout,
  git: GitStatus,
});

export const ActionEvents = UiSchema.TaggedEnum({ Closed: {}, Started: batchResults.Started });
export const formMessages = { ...batchResults, Closed: {}, Submitted: {} };
export const submission = { pending: Schema.Boolean, error: Schema.String };
export const ready = { pending: false, error: "" };

export function ActionForm<M>(
  h: Html.H<M>,
  options: {
    title: string;
    body: View.Children<M, never>;
    label: string | null;
    tone?: "primary" | "danger";
    pending: boolean;
    error: string;
    disabled?: boolean;
    focusCancel?: boolean;
    onClose: M;
    onSubmit: M;
    submitOnEnter?: boolean;
  },
) {
  const container = options.submitOnEnter
    ? h.form.attrs({ novalidate: "" }).on("submit", options.onSubmit)
    : h.div;

  return Dialog(h, {
    key: "action",
    title: options.title,
    open: true,
    onClose: options.onClose,
    content: [
      container.class("space-y-4 text-sm").children(
        options.body,
        h.p.attr("role", "status").class("text-danger").children(options.error),
        h.div.class("flex justify-end gap-3").children(
          Button(h, { onPress: options.onClose })
            .attr("autofocus", options.focusCancel ? "" : undefined)
            .children(options.label === null ? "Close" : "Cancel"),
          options.label !== null &&
            Button(h, {
              tone: options.tone ?? "primary",
              ...(options.submitOnEnter
                ? { type: "submit" as const }
                : { onPress: options.onSubmit }),
              disabled: options.pending || options.disabled === true,
            }).children(options.pending ? "Starting…" : options.label),
        ),
      ),
    ],
  });
}
