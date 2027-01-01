import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";

import type { Html } from "effect/ui/html";

export const overtaken =
  "This changed after you opened it, so nothing was changed. Close this and check it, then try again.";

export function confirmDialog<M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly title: string;
    readonly body: string;
    readonly problem: string | null;
    readonly busy: boolean;
    readonly cancel: string;
    readonly confirm: string;
    readonly tone?: "danger" | "primary";
    readonly onCancel: M;
    readonly onConfirm: M;
  },
) {
  return Dialog(h, {
    key: options.key,
    title: options.title,
    open: true,
    dismissible: !options.busy,
    onClose: options.onCancel,
    content: [
      h.div.class("space-y-4 text-sm").children(
        h.p.children(options.body),
        options.problem !== null &&
          h.p.attr("role", "alert").class("text-danger").children(options.problem),
        h.div.class("flex flex-wrap justify-end gap-2").children(
          Button(h, { disabled: options.busy, onPress: options.onCancel }).children(options.cancel),
          Button(h, {
            tone: options.tone ?? "danger",
            disabled: options.busy || options.problem === overtaken,
            focusableWhenDisabled: true,
            onPress: options.onConfirm,
          }).children(options.confirm),
        ),
      ),
    ],
  });
}
