import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { BatchRequest } from "@fleetfrog/protocol/domain/activity";

import { ActionEvents, ActionForm, formMessages, ready, submission } from "./ActionForm.ts";
import { StartBatch, startBatch } from "./StartBatch.ts";

import type { View } from "effect/ui";

const Message = UiSchema.TaggedEnum({ ...formMessages, Submitted: { request: BatchRequest } });

export function confirmation<P extends Schema.Codec<unknown, unknown>>(
  name: string,
  props: P,
  describe: (
    h: Html.H<typeof Message.Type>,
    props: P["Type"],
  ) => {
    title: string;
    body: View.Children<typeof Message.Type, never>;
    tone?: "danger";
    focusCancel?: boolean;
    action: { label: string; request: BatchRequest } | null;
  },
) {
  return Html.component({
    name,
    props,
    model: Schema.Struct(submission),
    message: Message,
    events: ActionEvents,
    restore: false,
  })
    .make({
      init: () => ready,
      update: {
        Closed: ($) => $.emit(ActionEvents.Closed()),
        Submitted: ($, { request }) =>
          $.model.pending
            ? $.model
            : $.evolve({ pending: true, error: null }).run(startBatch(request)),
        Started: ($, { batchId }) => $.emit(ActionEvents.Started({ batchId })),
        FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
      },
      view: (h, model) => {
        const { action, ...details } = describe(h, h.props);

        return ActionForm(h, {
          ...details,
          ...model,
          label: action?.label ?? null,
          onSubmit:
            action === null ? Message.Closed() : Message.Submitted({ request: action.request }),
          onClose: Message.Closed(),
        });
      },
    })
    .pipe(Component.provide(StartBatch.layer));
}
