import { Effect, Schema } from "effect";
import { Command, Component } from "effect/ui";
import { ClipboardList } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { viewCopy } from "../preferences/preferenceCopy.ts";
import { toolClass } from "./overviewMenus.ts";

import type { Html } from "effect/ui/html";

export function summaryPreference(page: "grid" | "containers") {
  const copy = viewCopy("fleetfrog." + page + "Summary", Schema.NullOr(Schema.Boolean), null);

  const remember = Command.make(
    "web/RememberSummary/" + page,
    { args: { open: Schema.Boolean } },
    ({ open }) =>
      Effect.sync(() => {
        copy.save(open);

        return Component.noop;
      }),
  );

  return { load: copy.load, save: (open: boolean) => remember.make({ open }) };
}

export function SummaryButton<M>(
  h: Html.H<M>,
  {
    open,
    toggle,
    id,
  }: { readonly open: boolean | undefined; readonly toggle: M; readonly id?: string },
) {
  return h.button
    .key("summary")
    .attrs({
      type: "button",
      id,
      title: open === undefined ? "Summary" : open ? "Hide summary" : "Show summary",
      "aria-expanded": open === undefined ? undefined : open ? "true" : "false",
    })
    .on("click", toggle)
    .class(toolClass(Boolean(open)), open === undefined ? "lg:hidden" : "max-lg:hidden")
    .children(Icon(h, ClipboardList), h.span.class("sr-only").children("Summary"));
}
