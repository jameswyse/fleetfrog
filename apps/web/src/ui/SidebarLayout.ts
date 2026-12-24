import { backToList } from "./backToList.ts";

import type { Renderer, View } from "effect/ui";
import type { Html } from "effect/ui/html";

export const sidebarLinkClass =
  "flex min-h-9 items-center gap-2.5 rounded-lg px-2.5 pointer-coarse:min-h-11 text-sm text-ink-muted hover:bg-surface-raised hover:text-ink aria-[current=page]:bg-surface-raised aria-[current=page]:text-ink";

export const sidebarSubmenuClass = "ms-[17px] mt-0.5 space-y-0.5";

export const sidebarSubmenuItemClass =
  "relative ps-3 before:absolute before:start-0 before:top-0 before:-bottom-0.5 before:w-px before:bg-line last:before:hidden after:absolute after:start-0 after:top-0 after:h-[18px] pointer-coarse:after:h-[22px] after:w-2.5 after:rounded-es-md after:border-s after:border-b after:border-line first:before:-top-2.5 first:after:-top-2.5 first:after:h-[28px] pointer-coarse:first:after:h-[32px]";

export function SidebarLayout<M, R, Body extends View.Content<M, unknown> | null>(
  h: Html.H<M>,
  sidebar: View.Content<M, R>,
  content: Body,
) {
  return h.div
    .class("flex flex-col md:flex-row")
    .children(
      h.aside
        .class(
          "border-b border-line bg-surface md:w-64 md:shrink-0 md:border-e md:border-b-0 lg:sticky lg:top-(--app-header-height) lg:h-[calc(100dvh-var(--app-header-height))] lg:overflow-y-auto",
        )
        .children(sidebar),
      h.div.class("min-w-0 flex-1").children(content),
    );
}

export function SidebarPage<M, R>(
  h: Html.H<M>,
  options: {
    title: string;
    heading?: Renderer.Ref<HTMLHeadingElement>;
    opensAtFragment?: true;
    parents?: ReadonlyArray<{ label: string; href: string }>;
    action?: View.Content<M, R>;
    aside?: View.Content<M, R>;
    content: View.Children<M, R>;
  },
) {
  const title = h.h1
    .attrs({ tabindex: "-1", autofocus: options.opensAtFragment ? undefined : "" })
    .class("min-w-0 scroll-mt-20 text-base font-semibold")
    .children(options.title);

  const heading = options.heading ? title.ref(options.heading) : title;

  return h.div(
    h.div
      .class(
        "flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-2 sm:px-8",
      )
      .children(
        options.parents?.length
          ? h.nav
              .attr("aria-label", "Breadcrumb")
              .class("min-w-0")
              .children(
                h.ol.class("flex flex-wrap items-center gap-x-2 text-base").children(
                  options.parents.map((parent) =>
                    h.li
                      .class("flex items-center gap-x-2")
                      .children(
                        h.a
                          .attr("href", parent.href)
                          .onMount(backToList())
                          .class("text-ink-muted hover:text-ink hover:underline")
                          .children(parent.label),
                        h.span.attr("aria-hidden", "true").class("text-ink-muted").children("/"),
                      ),
                  ),
                  h.li.attr("aria-current", "page").children(heading),
                ),
              )
          : heading,
        options.action && h.div.class("ms-auto").children(options.action),
      ),
    h.div
      .class("flex flex-col gap-8 px-4 py-8 sm:px-8 xl:flex-row xl:items-start")
      .children(
        h.div.class("min-w-0 space-y-8 xl:flex-1").children(options.content),
        options.aside && h.aside.class("space-y-6 xl:w-96 xl:shrink-0").children(options.aside),
      ),
  );
}
