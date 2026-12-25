import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Split } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { notice } from "#/ui/notice.ts";
import { MessagePlace, ProjectId } from "@fleetfrog/protocol/domain/history";

import { RecordForm } from "../projects/RecordForm.ts";

const Message = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Saved: { announcement: Schema.String },
});

const openButton = Html.ref("Record decision", "button");
const saved = notice("record-decision");

export const RecordDecision = Html.component({
  name: "RecordDecision",
  props: Schema.Struct({
    owner: Schema.String,
    project: ProjectId,
    message: MessagePlace,
    label: Schema.String,
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
}).make({
  init: () => ({ open: false }),
  update: {
    Opened: ($) => $.evolve({ open: true }).send(ToastProvider, saved.cleared),
    Closed: ($) => $.evolve({ open: false }),
    Saved: ($, { announcement }) =>
      $.evolve({ open: false })
        .run(HtmlCommand.focus(openButton, () => Component.noop))
        .send(ToastProvider, saved.confirmed(announcement)),
  },
  view: (h, { open }) => {
    const { owner, project, message, label } = h.props;

    return h.span.class("inline-flex").children(
      h.button
        .ref(openButton)
        .attrs({ type: "button", "aria-label": label, title: label })
        .on("click", () => Message.Opened())
        .class(
          "relative grid size-7 place-items-center rounded-md text-ink-muted after:absolute after:-inset-y-1 hover:bg-fill-hover hover:text-ink",
        )
        .children(Icon(h, Split, "size-3.5")),
      open &&
        RecordForm(h, {
          key: "form",
          props: { owner, projectId: project, editing: null, latest: null, message },
          onEmit: {
            Closed: () => Message.Closed(),
            Confirmed: () => Message.Closed(),
            Saved: ({ announcement }) => Message.Saved({ announcement }),
          },
        }),
    );
  },
});
