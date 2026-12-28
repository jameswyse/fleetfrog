import { sectionBody, sectionHeading } from "./sectionBand.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export function SettingsSection<M, R = never>(
  h: Html.H<M>,
  {
    title,
    hideTitle = false,
    status,
    children,
  }: {
    title: string;
    hideTitle?: boolean;
    status?: View.Content<M, R>;
    children: View.Children<M, R>;
  },
) {
  return h.section(
    h.div
      .class(
        hideTitle
          ? "sr-only"
          : `flex justify-between gap-4 px-5 max-xs:px-3 max-xs:flex-wrap max-xs:gap-y-1 ${sectionHeading}`,
      )
      .children(
        h.h2.class("flex min-h-9 items-center text-base font-semibold").children(title),
        status,
      ),
    h.div
      .class(`divide-y divide-line ${sectionBody}`, hideTitle && "rounded-t-xl")
      .children(children),
  );
}

export function SettingsRow<M, R = never>(
  h: Html.H<M>,
  {
    title,
    description,
    htmlFor,
    alignEnd,
    control,
    children,
  }: {
    title: string | View.Content<M, R>;
    description?: string | View.Content<M, R>;
    htmlFor?: string;
    alignEnd?: boolean;
    control?: View.Content<M, R>;
    children?: View.Children<M, R>;
  },
) {
  return h.div
    .class("flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4 max-xs:px-3")
    .children(
      h.div.class("min-w-0 flex-1 basis-40").children(
        (htmlFor === undefined ? h.p : h.label.attr("for", htmlFor))
          .class("block text-sm font-medium")
          .children(title),
        description !== undefined &&
          h.p
            .attrs({ id: htmlFor === undefined ? undefined : htmlFor + "-description" })
            .class("mt-0.5 text-sm text-ink-muted")
            .children(description),
      ),
      control !== undefined &&
        h.div.class("max-w-full shrink-0", alignEnd && "ms-auto").children(control),
      children !== undefined && h.div.class("min-w-0 basis-full").children(children),
    );
}
