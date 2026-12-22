import { Schema } from "effect";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowLeft } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { ListPanelLayout } from "#/ui/ListPanelLayout.ts";

import { FleetOverview } from "./FleetOverview.ts";
import { MachinePage } from "./MachinePage.ts";
import { MachineSidebar } from "./MachineSidebar.ts";
import { PairMachine } from "./PairMachine.ts";

export const FleetRoute = AppRoute.subset(["Fleet", "Machine", "Pair"]);

export const FleetPage = Html.component({
  name: "FleetPage",
  props: Schema.Struct({ route: FleetRoute, owner: Schema.NullOr(Schema.String) }),
  model: Schema.Null,
  message: Schema.Never,
  restore: false,
  children: ({ props }) => ({
    overview: Component.child(FleetOverview, { props: { shown: props.route._tag === "Fleet" } }),
  }),
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { route: current, owner } = h.props;

    const heading = h.h1
      .attrs({ tabindex: "-1", autofocus: current._tag === "Fleet" ? "" : undefined })
      .class("sr-only")
      .children("Fleet");

    if (current._tag === "Fleet") {
      return h.div.class("flex flex-1 flex-col").children(heading, h.children.overview());
    }

    return ListPanelLayout(h, {
      heading,
      list: h.div.class("max-md:hidden").children(
        MachineSidebar(h, {
          key: "machines",
          props: {
            machineId: current._tag === "Machine" ? current.params.machineId : null,
            tab: current._tag === "Machine" ? current.search.tab : undefined,
          },
        }),
      ),
      layout: "padded",
      panel: [
        h.a
          .attr("href", AppRoute.Fleet.href())
          .class("inline-flex min-h-9 items-center gap-2 text-ink-muted hover:text-ink md:hidden")
          .children(Icon(h, ArrowLeft), "All machines"),
        current._tag === "Machine"
          ? MachinePage(h, {
              key: current.params.machineId,
              props: { route: current, owner },
            })
          : PairMachine(h, { props: { route: current } }),
      ],
    });
  },
});
