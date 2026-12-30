import { shortcutButton } from "../overview/filters/shortcutButtons.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { OverviewChoice } from "../overview/overviewSections.ts";

export function problemStatusBar<M, Selection extends string>(
  h: Html.H<M>,
  options: {
    readonly label: string;
    readonly choices: ReadonlyArray<OverviewChoice<Selection>>;
    readonly selection: Selection | null;
    readonly onChoose: (selection: Selection | null) => M;
    readonly add: View.Content<M>;
  },
) {
  const { label, choices, selection, onChoose, add } = options;

  return h.div.class("flex items-start justify-between gap-1 max-xs:flex-wrap").children(
    h.div
      .attrs({ role: "group", "aria-label": label })
      .class("flex flex-wrap gap-0.5")
      .children(
        choices.map((choice) =>
          shortcutButton(h, {
            key: choice.selection ?? "all",
            label: choice.label,
            count: choice.count,
            on: choice.selection === selection,
            onPress: onChoose(choice.selection),
            compact: true,
          }),
        ),
      ),
    add,
  );
}
