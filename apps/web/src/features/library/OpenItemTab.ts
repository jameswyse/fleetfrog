import { ExternalLink } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";

import type { Html } from "effect/ui/html";

export function standaloneAddress(
  item: string,
  { version, file }: { version?: number; file?: string } = {},
) {
  const search = { standalone: true as const, ...(file && { file }) };

  return version === undefined
    ? AppRoute.LibraryItem.href({ params: { item }, search })
    : AppRoute.LibraryVersion.href({ params: { item, version }, search });
}

export function OpenItemTab<M>(h: Html.H<M>, href: string) {
  return h.a
    .attrs({
      href,
      target: "_blank",
      rel: "noopener noreferrer",
      "aria-label": "Open in new tab",
      title: "Open in new tab",
    })
    .class(
      "grid size-9 shrink-0 place-items-center rounded-md border border-line bg-surface text-ink-muted hover:bg-surface-raised hover:text-ink pointer-coarse:size-11",
    )
    .children(Icon(h, ExternalLink));
}
