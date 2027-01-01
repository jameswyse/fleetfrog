import { Schema, Stream } from "effect";
import { Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { LateFailure, lateFailures } from "#/rpc/lateFailures.ts";

import { lateFailureToast } from "./lateFailureToast.ts";

const Message = UiSchema.TaggedEnum({ FailedLate: { failure: LateFailure } });

const reported = Subscription.make(
  "lateFailures",
  lateFailures.pipe(Stream.map((failure) => Message.FailedLate({ failure }))),
);

export const LateFailures = Html.component({
  name: "LateFailures",
  model: Schema.Null,
  message: Message,
  reads: { toasts: ToastProvider },
}).make({
  init: () => null,
  subscriptions: () => [reported],
  update: {
    FailedLate: ($, { failure }) => {
      const toast = lateFailureToast(failure);

      return $.send(ToastProvider, { _tag: "RequestedClose", id: toast.id }).send(ToastProvider, {
        _tag: "RequestedAdd",
        toast,
      });
    },
  },
  view: (h) => h.text(""),
});
