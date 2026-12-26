import { Schema, Struct } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { ListPanelLayout } from "#/ui/ListPanelLayout.ts";

import { CompareVersions } from "./CompareVersions.ts";
import { FleetOverview, OverviewRoute } from "./FleetOverview.ts";
import { MachinePage } from "./MachinePage.ts";
import { MachineSidebar } from "./MachineSidebar.ts";
import { PairMachine } from "./PairMachine.ts";

export const FleetRoute = AppRoute.subset(["Fleet", "Machine", "Pair"]);

const Message = UiSchema.TaggedEnum({ LeftOverview: { overview: OverviewRoute } });

const overviewWithoutComparison = ({ search }: OverviewRoute) =>
  AppRoute.Fleet({ search: Struct.omit(search, ["compare"]) });

const withoutComparison = (route: Exclude<typeof FleetRoute.Type, { readonly _tag: "Pair" }>) =>
  route._tag === "Fleet"
    ? overviewWithoutComparison(route)
    : AppRoute.Machine({
        params: route.params,
        search: Struct.omit(route.search, ["compare"]),
      });

function overviewRoute({ overview }: { overview: OverviewRoute }, route: typeof FleetRoute.Type) {
  return route._tag === "Fleet" ? route : overview;
}

export const FleetPage = Html.component({
  name: "FleetPage",
  props: Schema.Struct({ route: FleetRoute, owner: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({ overview: OverviewRoute }),
  message: Message,
  children: ({ model, props: { route, owner } }) => ({
    overview: Component.child(FleetOverview, {
      props: { route: overviewRoute(model, route), owner, shown: route._tag === "Fleet" },
    }),
  }),
}).make({
  init: ({ props }) => ({ overview: overviewRoute({ overview: AppRoute.Fleet() }, props.route) }),
  onPropsChange: ({ route }, previous) =>
    route._tag !== "Fleet" && previous.route._tag === "Fleet"
      ? Message.LeftOverview({ overview: overviewWithoutComparison(previous.route) })
      : undefined,
  update: { LeftOverview: ($, { overview }) => $.set({ overview }) },
  view: (h, model) => {
    const { route: current, owner } = h.props;

    const heading = h.h1
      .attrs({ tabindex: "-1", autofocus: current._tag === "Fleet" ? "" : undefined })
      .class("sr-only")
      .children("Fleet");

    const comparison =
      current._tag !== "Pair" &&
      current.search.compare === true &&
      CompareVersions(h, { key: "compare", props: { closesTo: withoutComparison(current) } });

    if (current._tag === "Fleet") {
      return h.div
        .class("flex flex-1 flex-col")
        .children(heading, h.children.overview(), comparison);
    }

    return ListPanelLayout(h, {
      heading,
      list: MachineSidebar(h, {
        key: "machines",
        props: {
          open: current._tag === "Machine" ? current : null,
          owner,
          overviewUrl: AppRoute.print(model.overview),
        },
      }),
      layout: "padded",
      panel: [
        current._tag === "Machine"
          ? MachinePage(h, {
              key: current.params.machineId,
              props: { route: current, owner, overview: model.overview },
            })
          : PairMachine(h, {
              key: current.search.machine ?? "new",
              props: { route: current },
            }),
        comparison,
      ],
    });
  },
});
