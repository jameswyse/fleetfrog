import type { Renderer, View } from "effect/ui";
import type { Html } from "effect/ui/html";

export const trashList = "divide-y divide-line rounded-xl border border-line bg-surface text-sm";

export function trashSection<M, R>(
  h: Html.H<M>,
  options: {
    readonly id: string;
    readonly title: string;
    readonly heading?: Renderer.Ref<HTMLHeadingElement>;
    readonly note: string;
    readonly outcome?: string | null;
    readonly action?: View.Children<M, R>[number];
    readonly content: View.Children<M, R>;
  },
) {
  const { id, title, heading, note, outcome, action, content } = options;

  const name = h.h2
    .attrs({ id, tabindex: "-1" })
    .class("scroll-mt-48 font-semibold lg:scroll-mt-20");

  return h.section
    .attr("aria-labelledby", id)
    .class("space-y-4")
    .children(
      h.div.class("flex flex-wrap items-start justify-between gap-x-6 gap-y-3").children(
        h.div.class("min-w-0 flex-1 basis-64").children(
          (heading ? name.ref(heading) : name).children(title),
          h.p
            .attr("role", outcome === undefined ? undefined : "status")
            .class("max-w-prose text-sm text-ink-muted wrap-anywhere")
            .children(outcome ?? note),
        ),
        action,
      ),
      ...content,
    );
}

export function emptyTrash<M>(h: Html.H<M>, text: string) {
  return h.p
    .key("empty")
    .class(
      "rounded-xl border border-dashed border-line px-4 py-8 text-center text-sm text-ink-muted",
    )
    .children(text);
}
