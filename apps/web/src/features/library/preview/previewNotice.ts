import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

export const previewNotice = <M>(
  h: Html.H<M>,
  icon: IconNode,
  heading: string,
  text: string,
  action: View.Content<M> | null = null,
  chosenIcon?: string,
) =>
  h.div
    .key("notice")
    .class(
      "grid min-h-full w-full place-content-center grid-cols-[minmax(0,max-content)] justify-items-center gap-3 p-6 text-center",
    )
    .children(
      chosenIcon
        ? PickedIcon(h, {
            key: "icon",
            icon: chosenIcon,
            fallback: "file",
            className: "size-10 text-ink-muted",
          })
        : Icon(h, icon, "size-10 text-ink-muted"),
      h.p.attr("dir", "auto").class("text-base font-semibold wrap-anywhere").children(heading),
      h.p.class("max-w-sm text-ink-muted").children(text),
      action,
    );

export const openInLibrary = <M>(h: Html.H<M>, href: string) =>
  h.a
    .attr("href", href)
    .class("font-medium text-accent-text hover:underline")
    .children("Open in Library");

export const previewFailure = <M>(
  h: Html.H<M>,
  { retrying, retry }: { readonly retrying: boolean; readonly retry: M },
) =>
  h.div
    .class("grid size-full place-content-center justify-items-center gap-3 p-6 text-center")
    .children(
      h.p
        .attr("role", "alert")
        .children("Couldn’t load this file. Check your connection and try again."),
      Button(h, { disabled: retrying, onPress: retry }).children("Try again"),
    );

export const previewLoading = <M>(h: Html.H<M>) => paneLoadingMark(h, "Hub", "size-full");

export const previewEmpty = <M>(h: Html.H<M>) =>
  h.p
    .class("grid size-full place-content-center p-6 text-ink-muted")
    .children("This file is empty.");
