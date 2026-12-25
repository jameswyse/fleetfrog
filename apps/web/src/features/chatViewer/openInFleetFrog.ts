import { ExternalLink } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import type { Html } from "effect/ui/html";

export const openInFleetFrog = <M>(h: Html.H<M>, link: string) =>
  h.a
    .key("open")
    .attrs({
      href: link,
      target: "_blank",
      rel: "noopener noreferrer",
      title: "Open in FleetFrog",
    })
    .class(
      "inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-[0.8125rem] font-medium text-ink-muted hover:bg-surface-raised hover:text-ink",
    )
    .children(
      Icon(h, ExternalLink),
      h.span.class("@max-[29rem]/page:sr-only").children("Open in FleetFrog"),
    );
