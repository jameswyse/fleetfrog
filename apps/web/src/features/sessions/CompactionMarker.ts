import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { chevron, disclosureRow } from "#/ui/disclosureRow.ts";
import { ConversationEntry } from "@fleetfrog/protocol/domain/history";

import { eventProps, EventText } from "./EventText.ts";
import { describeCompaction } from "./stepLabels.ts";

const [, , , CompactionEntry] = ConversationEntry.members;
const Message = UiSchema.TaggedEnum({ Toggled: {}, Targeted: {} });

export const CompactionMarker = Html.component({
  name: "CompactionMarker",
  props: Schema.Struct({ ...eventProps, compaction: CompactionEntry }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
}).make({
  init: ({ props: { target, compaction } }) => ({ open: target?.ordinal === compaction.ordinal }),
  onPropsChange: ({ target, compaction }, previous) =>
    target?.ordinal === compaction.ordinal && target.ordinal !== previous.target?.ordinal
      ? Message.Targeted()
      : undefined,
  update: {
    Toggled: ($) => $.evolve({ open: !$.model.open }),
    Targeted: () => ({ open: true }),
  },
  view: (h, { open }) => {
    const { compaction, ...event } = h.props;
    const { ordinal, hasSummary } = compaction;
    const size = describeCompaction(compaction);

    const label = [
      h.span.key("label").class("shrink-0").children("Compacted"),
      size !== null &&
        h.span.key("size").class("min-w-0 truncate text-[0.8125rem] tabular-nums").children(size),
      h.span.key("rule").attr("aria-hidden", "true").class("h-px min-w-4 flex-1 bg-line"),
    ];

    if (!hasSummary) {
      return h.p.class("flex min-h-9 items-center gap-2 text-sm text-ink-muted").children(label);
    }

    return h.div.children(
      h.button
        .attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
        .on("click", Message.Toggled())
        .class("-ms-2 text-ink-muted " + disclosureRow)
        .children(chevron(h, { open }), label),
      open &&
        h.div
          .class("mt-1 rounded-lg border border-line bg-surface p-3")
          .children(EventText(h, { ...event, ordinal, label: "Summary", kind: "setup" })),
    );
  },
});
