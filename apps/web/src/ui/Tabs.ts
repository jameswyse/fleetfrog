import { makeTabs as makeKitTabs } from "effect/ui/kit";

import type { Schema } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export function makeTabs<V extends string>(schema: Schema.Codec<V, string>) {
  const KitTabs = makeKitTabs({ value: schema });

  return function Tabs<M, R, Header = never>(
    h: Html.H<M>,
    options: {
      key: string;
      label: string;
      tabs: ReadonlyArray<{ value: V; label: string }>;
      current: V;
      onChoose: (value: V) => M;
      fill?: boolean;
      header?: (list: View.Content<M>) => View.Input<M, Header>;
      content: View.Input<M, R>;
    },
  ) {
    return KitTabs(h, {
      key: options.key,
      props: { tabs: options.tabs, value: options.current, activateOnFocus: true, loopFocus: true },
      onEmit: { Selected: ({ value }) => options.onChoose(value) },
      view: (p) => {
        const list = p
          .list(
            h.div
              .attr("aria-label", options.label)
              .class("flex gap-x-4 max-xs:flex-wrap @max-[21rem]/page:gap-x-3"),
          )
          .children(
            options.tabs.map(({ value, label }) =>
              p
                .tab({
                  element: h.button.class(
                    "-mb-px flex min-h-10 items-center gap-1.5 border-b-2 border-transparent text-sm font-medium whitespace-nowrap text-ink-muted hover:text-ink aria-selected:border-accent aria-selected:text-ink",
                  ),
                  value,
                })
                .children(label),
            ),
          );

        return p.root(options.fill ? h.div.class("flex min-h-0 flex-1 flex-col") : h.div).children(
          options.header ? options.header(list) : list,
          p
            .panel({
              element: (options.fill ? h.div.class("flex min-h-0 flex-1 flex-col") : h.div).forward(
                (node) => node.attr("tabindex", undefined),
              ),
              value: options.current,
            })
            ?.children(options.content),
        );
      },
    });
  };
}
