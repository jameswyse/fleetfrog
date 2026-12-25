import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export function ListPanelLayout<M, const Panel extends View.Children<M>, L = never>(
  h: Html.H<M>,
  options: {
    heading: View.Content<M> | null;
    list: View.Content<M, L> | null;
    panel: Panel;
    layout: "flush" | "centered" | "padded";
  },
) {
  const { heading, list, panel, layout } = options;

  return h.div
    .class(
      "flex-1 text-sm wrap-anywhere max-xs:wrap-break-word " +
        (list ? "md:grid md:grid-cols-[18rem_minmax(0,1fr)]" : "flex flex-col"),
    )
    .children(
      heading,
      list &&
        h.aside
          .class("border-b border-line bg-surface md:border-r md:border-b-0")
          .children(h.div.class("md:sticky md:top-(--app-header-height)").children(list)),
      h.div
        .class(
          layout === "flush"
            ? "w-full min-w-0 px-4 pb-6 sm:px-8"
            : "w-full min-w-0 px-4 py-5 sm:px-8 sm:py-6 " +
                (layout === "centered"
                  ? "flex flex-1 flex-col justify-center text-center"
                  : "space-y-5"),
        )
        .children(panel),
    );
}
