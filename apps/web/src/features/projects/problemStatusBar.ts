import { FilterBar } from "../overview/filters/FilterBar.ts";
import { singleFilter } from "../overview/filters/pageFilters.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export function problemStatusBar<M, Selection extends string>(
  h: Html.H<M>,
  options: {
    readonly choices: ReadonlyArray<{
      readonly selection: Selection;
      readonly label: string;
      readonly count: number | null;
    }>;
    readonly selection: Selection;
    readonly onChoose: (value: Selection | undefined) => M;
    readonly add: View.Content<M>;
  },
) {
  const { choices, selection, onChoose, add } = options;

  return FilterBar(h, {
    key: "status",
    shown: true,
    search: null,
    status: { text: null, hint: null, note: null, searching: false },
    filters: [
      singleFilter({
        id: "status",
        options: choices.map(({ selection: value, label, count }) => ({
          value,
          label,
          count,
          isDefault: value === "open",
        })),
        active: selection === "open" ? undefined : selection,
        shortcuts: { allCount: null },
        label: (value) => choices.find((c) => c.selection === value)?.label ?? value,
        onChange: onChoose,
      }),
    ],
    onClear: onChoose(undefined),
    actions: [add],
  });
}
