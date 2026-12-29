import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CircleCheck, Clock3, FilePenLine } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { PullRequestReviewers } from "@fleetfrog/protocol/dashboard/pullRequests";

const Message = UiSchema.TaggedEnum({ Changed: { open: Schema.Boolean } });

export const Reviewers = Html.component({
  name: "Reviewers",
  props: PullRequestReviewers,
  model: Schema.Boolean,
  restore: false,
  message: Message,
}).make({
  init: () => false,
  update: { Changed: (_, { open }) => open },
  view: (h, open) => {
    const { approved, changesRequested, awaitingReview, partial } = h.props;

    const groups = [
      { names: approved, icon: CircleCheck, tone: "text-clean", label: "approved" },
      {
        names: changesRequested,
        icon: FilePenLine,
        tone: "text-changes",
        label: "requested changes",
      },
      { names: awaitingReview, icon: Clock3, tone: "text-ink-muted", label: "awaiting review" },
    ].filter(({ names }) => names.length);

    if (!groups.length && !partial) {
      return h.span.class("text-ink-muted").children("—");
    }

    const counts = groups.map(({ names, label }) => `${names.length} ${label}`);

    return Menu(h, {
      key: "reviewers",
      label: ["Reviewers", ...counts, ...(partial ? ["Partial list"] : [])].join(", "),
      open,
      openOnHover: true,
      onOpenChange: (next) => Message.Changed({ open: next }),
      triggerClass:
        "flex min-h-7 min-w-7 cursor-pointer flex-wrap items-center gap-x-1.5 rounded text-start tabular-nums hover:bg-fill aria-expanded:bg-fill pointer-coarse:-mt-1 pointer-coarse:-mb-3 pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:pb-2",
      trigger: [
        ...groups.map(({ names, icon, tone, label }) =>
          h.span
            .key(label)
            .class("inline-flex items-center gap-1", tone)
            .children(Icon(h, icon, "size-3.5"), String(names.length)),
        ),
        partial && h.span.class("text-ink-muted").children("Partial"),
      ],
      content: [
        h.div.class("px-2 py-1 text-sm wrap-anywhere").children(
          groups.flatMap(({ names, label }) =>
            names.map((name) => h.div.key(name).children(`@${name} ${label}`)),
          ),
          partial && h.div.children("Open the pull request for the full list."),
        ),
      ],
    });
  },
});
