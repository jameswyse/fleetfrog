import { Tabs as KitTabs } from "effect/ui/kit";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export function Tabs<M, R>(
  h: Html.H<M>,
  options: {
    key: string;
    label: string;
    tabs: ReadonlyArray<{ value: string; label: string }>;
    current: string;
    onChoose: (value: string) => M;
    content: View.Children<M, R>;
  },
) {
  return KitTabs(h, {
    key: options.key,
    props: { tabs: options.tabs, value: options.current, activateOnFocus: true, loopFocus: true },
    onEmit: { Selected: ({ value }) => options.onChoose(value) },
    view: (p) =>
      p.root(h.div).children(
        p.list(h.div.attr("aria-label", options.label).class("flex gap-4")).children(
          options.tabs.map(({ value, label }) =>
            p
              .tab({
                element: h.button.class(
                  "-mb-px flex min-h-10 items-center gap-1.5 border-b-2 border-transparent text-sm font-medium text-ink-muted hover:text-ink aria-selected:border-accent aria-selected:text-ink",
                ),
                value,
              })
              .children(label),
          ),
        ),
        p.panel({ element: h.div, value: options.current })?.children(options.content),
      ),
  });
}
