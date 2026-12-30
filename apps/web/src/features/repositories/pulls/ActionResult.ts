import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CircleCheck, CircleX, Clock3, CircleMinus } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { PullRequestActions } from "@fleetfrog/protocol/dashboard/pullRequests";

const Message = UiSchema.TaggedEnum({ Changed: { open: Schema.Boolean } });

const results = {
  passed: [CircleCheck, "Actions passed", "text-clean"],
  failed: [CircleX, "Actions failed", "text-danger"],
  running: [Clock3, "Actions running", "text-ink-muted"],
  partial: [CircleMinus, "Incomplete", "text-ink-muted"],
  skipped: [CircleMinus, "Skipped", "text-ink-muted"],
  none: [CircleMinus, "No runs", "text-ink-muted"],
  unavailable: [CircleMinus, "Unavailable", "text-ink-muted"],
} as const;

export const ActionResult = Html.component({
  name: "ActionResult",
  props: Schema.Struct({
    result: PullRequestActions.pick(
      PullRequestActions.literals.filter((value) => value !== "needs-access"),
    ),
  }),
  model: Schema.Boolean,
  restore: false,
  message: Message,
}).make({
  init: () => false,
  update: { Changed: (_, { open }) => open },
  view: (h, open) => {
    const { result } = h.props;

    const [icon, label, tone] = results[result];

    const detail = {
      passed: "GitHub Actions passed.",
      failed: "A GitHub Actions workflow failed.",
      running: "GitHub Actions is running.",
      none: "No GitHub Actions runs for this commit.",
      partial: "GitHub Actions results are incomplete.",
      skipped: "No GitHub Actions workflow reported a pass or failure.",
      unavailable: "FleetFrog couldn't verify checks for this commit.",
    }[result];

    return Menu(h, {
      key: "actions",
      label,
      open,
      openOnHover: true,
      onOpenChange: (next) => Message.Changed({ open: next }),
      triggerClass:
        "flex min-h-7 items-center gap-1 rounded text-start hover:bg-fill pointer-coarse:min-h-11 " +
        tone,
      trigger: [Icon(h, icon, "size-3.5 shrink-0"), label],
      content: [
        h.div
          .class("max-w-64 px-2 py-1 text-sm")
          .children(detail, " Open the pull request on GitHub for all checks."),
      ],
    });
  },
});
