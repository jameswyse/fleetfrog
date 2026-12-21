import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export function SettingsSection<M, R = never>(
  h: Html.H<M>,
  {
    title,
    status,
    children,
  }: {
    title: string;
    status?: View.Content<M, R>;
    children: View.Children<M, R>;
  },
) {
  return h.section(
    h.div
      .class("mb-2 flex items-baseline justify-between gap-4 px-1")
      .children(h.h2.class("text-sm text-ink-muted").children(title), status),
    h.div
      .class("divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface")
      .children(children),
  );
}

export function SettingsRow<M, R = never>(
  h: Html.H<M>,
  {
    title,
    description,
    htmlFor,
    control,
    children,
  }: {
    title: string | View.Content<M, R>;
    description?: string | View.Content<M, R>;
    htmlFor?: string;
    control?: View.Content<M, R>;
    children?: View.Children<M, R>;
  },
) {
  return h.div
    .class("flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4")
    .children(
      h.div.class("min-w-0 flex-1 basis-64").children(
        (htmlFor === undefined ? h.p : h.label.attr("for", htmlFor))
          .class("block text-sm font-medium")
          .children(title),
        description !== undefined &&
          h.p
            .attrs({ id: htmlFor === undefined ? undefined : htmlFor + "-description" })
            .class("mt-0.5 text-sm text-ink-muted")
            .children(description),
      ),
      control !== undefined && h.div.class("max-w-full shrink-0").children(control),
      children !== undefined && h.div.class("basis-full").children(children),
    );
}

export function SidePanel<M, R = never>(
  h: Html.H<M>,
  { title, children }: { title: string; children: View.Children<M, R> },
) {
  return h.section(
    h.h2.class("mb-2 px-1 text-sm text-ink-muted").children(title),
    h.dl.class("space-y-3 rounded-xl border border-line bg-surface px-4 py-4").children(children),
  );
}

export function SideDetail<M, R = never>(
  h: Html.H<M>,
  { term, children }: { term: string; children: View.Children<M, R> },
) {
  return h.div(
    h.dt.class("text-xs text-ink-muted").children(term),
    h.dd.class("mt-0.5 text-sm break-words").children(children),
  );
}
