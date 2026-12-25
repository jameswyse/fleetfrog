import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { LineLoading } from "#/ui/Loading.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { HubRequestError } from "#/rpc/Hub.ts";

export function InspectionForm<M>(
  h: Html.H<M>,
  options: {
    title: string;
    path: string;
    checking: string;
    failure: string | null;
    notice?: string | null;
    details: View.Children<M, never> | null;
    label: string;
    tone: "primary" | "danger";
    pending: boolean;
    error: HubRequestError | null;
    disabled?: boolean;
    onClose: M;
    onSubmit: M;
  },
) {
  return Dialog(h, {
    key: "inspection",
    title: options.title,
    open: true,
    onClose: options.onClose,
    content: [
      h.div.class("space-y-4 text-sm").children(
        h.p.class("font-mono text-[0.8125rem] break-all text-ink-muted").children(options.path),
        h.p
          .attr("role", "status")
          .class("break-words")
          .children(
            options.failure !== null
              ? h.span.class("text-danger").children(options.failure)
              : options.details === null
                ? h.span.class("text-ink-muted").children(LineLoading(h, options.checking))
                : options.notice && h.span.class("text-changes").children(options.notice),
          ),
        options.details,
        h.p.attr("role", "status").class("text-danger").children(options.error?.message),
        h.div.class("flex flex-wrap justify-end gap-3").children(
          Button(h, { onPress: options.onClose }).children("Cancel"),
          options.details !== null &&
            Button(h, {
              onPress: options.onSubmit,
              tone: options.tone,
              disabled: options.pending || options.disabled === true,
            }).children(options.pending ? "Starting…" : options.label),
        ),
      ),
    ],
  });
}
