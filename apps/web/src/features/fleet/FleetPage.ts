import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowLeft } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Icon } from "#/ui/Icon.ts";
import { ListPanelLayout } from "#/ui/ListPanelLayout.ts";

import { FleetOverview } from "./FleetOverview.ts";
import { MachineList } from "./MachineList.ts";
import { MachineSettings } from "./MachineSettings.ts";
import { PairMachine } from "./PairMachine.ts";

const Message = UiSchema.TaggedEnum({ Filtered: { filter: Schema.String } });
export const FleetRoute = AppRoute.subset(["Fleet", "Machine", "Pair"]);

export const FleetPage = Html.component({
  name: "FleetPage",
  props: Schema.Struct({ route: FleetRoute }),
  model: Schema.Struct({ filter: Schema.String }),
  message: Message,
  restore: false,
  queries: { fleet: fleetQuery },
  children: ({ props }) => ({
    overview: Component.child(FleetOverview, { props: { shown: props.route._tag === "Fleet" } }),
  }),
}).make({
  init: () => ({ filter: "" }),
  update: { Filtered: ($, { filter }) => $.evolve({ filter }) },
  view: (h, { filter }) => {
    const { route: current } = h.props;

    const heading = h.h1
      .attrs({ tabindex: "-1", autofocus: current._tag === "Fleet" ? "" : undefined })
      .class("sr-only")
      .children("Fleet");

    if (current._tag === "Fleet") {
      return h.div.class("flex flex-1 flex-col").children(heading, h.children.overview());
    }

    return ListPanelLayout(h, {
      heading,
      list: MachineList(h, {
        fleet: currentFleet(h.queries.fleet),
        route: current,
        filter,
        filtered: (value) => Message.Filtered({ filter: value }),
      }),
      layout: "padded",
      panel: [
        h.a
          .attr("href", AppRoute.Fleet.href())
          .class("inline-flex min-h-9 items-center gap-2 text-ink-muted hover:text-ink")
          .children(Icon(h, ArrowLeft), "All machines"),
        current._tag === "Machine"
          ? MachineSettings(h, { key: current.params.machineId, props: { route: current } })
          : PairMachine(h, { props: { route: current } }),
      ],
    });
  },
});
