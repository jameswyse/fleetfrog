import { Schema } from "effect";

import { ProjectCommand } from "@fleetfrog/protocol/projects";

import { action } from "./directoryModel.ts";

import type { Html } from "effect/ui/html";

export const linkMessages = {
  Submitted: { command: ProjectCommand },
  ChangedConfirmation: { confirm: Schema.Boolean },
  Cancelled: {},
};

export function remove<M>(
  h: Html.H<M>,
  Message: {
    Submitted: (args: { command: ProjectCommand }) => M;
    ChangedConfirmation: (args: { confirm: boolean }) => M;
  },
  {
    confirm,
    blocked,
    label,
    identifier,
    command,
  }: {
    confirm: boolean;
    blocked: boolean;
    label: string;
    identifier: string;
    command: () => ProjectCommand;
  },
) {
  return h.div
    .class("ml-auto flex flex-wrap items-center gap-2 max-md:min-w-0 max-md:wrap-anywhere")
    .children(
      confirm && h.span.children("Remove ", h.strong.children(identifier), " from the project?"),
      h.button
        .class(action)
        .attr("type", "button")
        .disabled(blocked)
        .on("click", () =>
          confirm
            ? Message.Submitted({ command: command() })
            : Message.ChangedConfirmation({ confirm: true }),
        )
        .children(confirm ? "Confirm removal" : label),
      confirm &&
        h.button
          .class(action)
          .attr("type", "button")
          .disabled(blocked)
          .on("click", Message.ChangedConfirmation({ confirm: false }))
          .children("Keep link"),
    );
}
