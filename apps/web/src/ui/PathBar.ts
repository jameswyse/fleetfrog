import { ArrowLeft } from "lucide";

import { backToList } from "./backToList.ts";
import { Icon } from "./Icon.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

type Level = { readonly name: string; readonly href: string };

export function PathBar<M, R = never>(
  h: Html.H<M>,
  {
    name,
    icon,
    levels,
    label,
    backLabel,
    opensPage = false,
    actions,
  }: {
    name: string;
    icon?: View.Content<M>;
    levels: readonly Level[];
    label: string;
    backLabel: string;
    opensPage?: boolean;
    actions?: View.Input<M, R>;
  },
) {
  const back = levels.at(-1);
  const link = () => (opensPage ? h.a.onMount(backToList()) : h.a);
  const separator = h.span.attr("aria-hidden", "true").class("text-ink-muted").children("/");

  return h.div.class("flex min-w-0 items-center gap-2 text-sm").children(
    back &&
      link()
        .attrs({ href: back.href, "aria-label": backLabel })
        .class(
          "inline-flex min-h-11 items-center text-ink-muted hover:text-ink",
          "-ms-[14px] w-11 shrink-0 justify-center rounded-md hover:bg-fill-hover max-xs:ms-0 max-xs:justify-start",
        )
        .children(Icon(h, ArrowLeft, "rtl:-scale-x-100")),
    h.nav
      .attr("aria-label", label)
      .class("@container min-w-0 flex-1")
      .children(
        h.div.class("flex min-w-0 items-center gap-2").children(
          levels.map((level, index) =>
            h.span
              .key(level.href)
              .class(
                "flex min-w-0 items-center gap-2",
                index === levels.length - 1 ? "max-w-[45%]" : "max-w-[35%]",
                index > 0 && index < levels.length - 1 && "@max-xl:hidden",
                index < levels.length - 1 && "@max-xs:hidden",
                levels.length > 1 && "@max-[12rem]:hidden",
              )
              .children(
                link()
                  .attr("href", level.href)
                  .class(
                    "group inline-flex min-h-11 min-w-0 items-center text-ink-muted hover:text-ink",
                  )
                  .children(h.span.class("truncate group-hover:underline").children(level.name)),
                separator,
              ),
          ),
          icon,
          h.h1
            .attrs({
              title: name,
              "aria-current": "page",
              ...(opensPage && { tabindex: "-1", autofocus: "" }),
            })
            .class("min-w-0 truncate font-semibold")
            .children(name),
        ),
      ),
    actions,
  );
}
