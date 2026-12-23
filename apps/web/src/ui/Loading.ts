import { Spinner } from "./Button.ts";

import type { Html } from "effect/ui/html";

type LoadingPlace = "page" | "settings" | "pane";

function loadingMark<M>(h: Html.H<M>, place: LoadingPlace, className: string) {
  return h.div.key("loading").attr("data-loading", place).class(className);
}

export const pageLoading = <M>(h: Html.H<M>) => loadingMark(h, "page", "");

export const settingsLoading = <M>(h: Html.H<M>) => loadingMark(h, "settings", "min-h-32");

export const paneLoading = <M>(h: Html.H<M>, className = "min-h-[50dvh]") =>
  loadingMark(h, "pane", className);

export function PanelLoading<M>(h: Html.H<M>, label: string, className = "py-10") {
  return h.div
    .key("loading")
    .attr("role", "status")
    .class("grid place-items-center text-center text-sm text-ink-muted " + className)
    .children(
      h.p
        .class("appears-late flex flex-col items-center gap-2.5")
        .children(Spinner(h, "", "size-5"), label),
    );
}

export function LineLoading<M>(h: Html.H<M>, label: string) {
  return h.span
    .key("loading")
    .attr("role", "status")
    .children(h.span.class("appears-late flex items-center gap-2").children(Spinner(h), label));
}
