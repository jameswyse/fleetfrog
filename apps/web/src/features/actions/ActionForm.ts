import { Predicate, Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Checkout, GitStatus } from "@fleetfrog/protocol/domain/checkout";
import { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

import { batchResults } from "./StartBatch.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { HubRequestError } from "#/rpc/Hub.ts";

export const CheckoutActionProps = Schema.Struct({
  repository: Repository,
  machine: Machine,
  checkout: Checkout,
  git: GitStatus,
});

export const ActionEvents = UiSchema.TaggedEnum({ Closed: {}, Started: batchResults.Started });
export const formMessages = { ...batchResults, Closed: {}, Submitted: {} };

export const submission = {
  pending: Schema.Boolean,
  error: Schema.NullOr(batchResults.FailedToConfirm.error),
};

export const ready = { pending: false, error: null };

export function ActionForm<M, R>(
  h: Html.H<M>,
  options: {
    title: string;
    body: View.Children<M, R>;
    label: string | null;
    tone?: "primary" | "danger";
    pending: boolean;
    error: HubRequestError | string | null;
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
    dismissible: !options.pending,
    content: [
      container.class("space-y-4 text-sm").children(
        h.div
          .attr("inert", options.pending ? "" : undefined)
          .class("space-y-4")
          .children(options.body),
        h.p
          .attr("role", "status")
          .class("text-danger")
          .children(Predicate.isString(options.error) ? options.error : options.error?.message),
        h.div.class("flex flex-wrap justify-end gap-3 max-md:[&_button]:min-h-[44px]").children(
          Button(h, { onPress: options.onClose, disabled: options.pending })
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
