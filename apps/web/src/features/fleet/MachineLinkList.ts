import { ArrowUpRight } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import type { Html } from "effect/ui/html";

import type { MachineLinks } from "@fleetfrog/protocol/domain/machineLink";

export function MachineLinkList<M>(h: Html.H<M>, links: MachineLinks) {
  return h.ul
    .attr("aria-label", "Links")
    .class("flex flex-wrap gap-x-4 gap-y-1 text-sm")
    .children(
      links.map(({ name, address }) =>
        h.li
          .key(name)
          .class("min-w-0")
          .children(
            h.a
              .attrs({ href: address, target: "_blank", rel: "noreferrer", title: address })
              .class(
                "inline-flex max-w-full items-center gap-0.5 text-accent-text underline-offset-2 pointer-coarse:py-2 hover:underline",
              )
              .children(
                h.span.class("min-w-0 wrap-anywhere").children(name),
                Icon(h, ArrowUpRight, "size-3.5"),
                h.span.class("sr-only").children(" (opens in a new tab)"),
              ),
          ),
      ),
    );
}
