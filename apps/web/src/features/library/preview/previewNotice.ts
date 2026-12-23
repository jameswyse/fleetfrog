import { Icon } from "#/ui/Icon.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

export const previewNotice = <M>(
  h: Html.H<M>,
  icon: IconNode,
  heading: string,
  text: string,
  action: View.Content<M> | null = null,
) =>
  h.div
    .key("notice")
    .class(
      "grid min-h-full w-full place-content-center grid-cols-[minmax(0,max-content)] justify-items-center gap-3 p-6 text-center",
    )
    .children(
      Icon(h, icon, "size-10 text-ink-muted"),
      h.p.attr("dir", "auto").class("text-base font-semibold wrap-anywhere").children(heading),
      h.p.class("max-w-sm text-ink-muted").children(text),
      action,
    );

export const previewLoading = <M>(h: Html.H<M>) => paneLoadingMark(h, "size-full");
