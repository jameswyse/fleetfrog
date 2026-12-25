import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Check, Copy, X } from "lucide";

import { copyText } from "./copyText.ts";
import { Icon } from "./Icon.ts";
import { notice } from "./notice.ts";

export const CopyOutcome = Schema.Literals(["idle", "copied", "refused"]);
type CopyOutcome = typeof CopyOutcome.Type;

const shownFor = "2 seconds";

const icons = { idle: Copy, copied: Check, refused: X };
const announcements = { idle: "", copied: "Copied.", refused: "Couldn’t copy." };

export function copyIconButton<M>(
  h: Html.H<M>,
  { label, outcome, onPress }: { label: string; outcome: CopyOutcome; onPress: M },
) {
  return h.span.class("inline-flex").children(
    h.button
      .attrs({
        type: "button",
        "aria-label": label,
        title: outcome === "idle" ? label : announcements[outcome],
      })
      .on("click", onPress)
      .class(
        "relative grid size-7 place-items-center rounded-md text-ink-muted after:absolute after:-inset-1 hover:bg-fill-hover hover:text-ink",
      )
      .children(Icon(h, icons[outcome], "size-3.5")),
    h.span.attr("role", "status").class("sr-only").children(announcements[outcome]),
  );
}

const Message = UiSchema.TaggedEnum({ Pressed: {}, Finished: { outcome: CopyOutcome } });

export const copyFinished = ({ copied }: { copied: boolean }) => (copied ? "copied" : "refused");

const copy = Command.make("Copy", { args: { text: Schema.String } }, ({ text }) =>
  Effect.map(copyText(text), (copied) => Message.Finished({ outcome: copyFinished({ copied }) })),
);

const waitToForget = Command.make("ForgetCopy", {}, () =>
  Effect.as(Effect.sleep(shownFor), Component.noop),
);

export const forgetCopy = <M>(forgotten: M) => Command.map(waitToForget.make({}), () => forgotten);

const refusedCopy = notice("copy");

export const CopyIconButton = Html.component({
  name: "CopyIconButton",
  props: Schema.Struct({ label: Schema.String, text: Schema.String }),
  model: Schema.Struct({ outcome: CopyOutcome }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
}).make({
  init: () => ({ outcome: "idle" }),
  update: {
    Pressed: ($) =>
      $.send(ToastProvider, refusedCopy.cleared).run(copy.make({ text: $.props.text })),
    Finished: ($, { outcome }) => {
      const shown = $.evolve({ outcome });

      if (outcome === "idle") {
        return shown;
      }

      const forgotten = shown.run(forgetCopy(Message.Finished({ outcome: "idle" })));

      return outcome === "refused"
        ? forgotten.send(
            ToastProvider,
            refusedCopy.failed("Couldn’t copy. Select the text and copy it yourself."),
          )
        : forgotten;
    },
  },
  view: (h, { outcome }) =>
    copyIconButton(h, { label: h.props.label, outcome, onPress: Message.Pressed() }),
});
