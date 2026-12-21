import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowLeft, Layers } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Icon } from "#/ui/Icon.ts";
import { ListPanelLayout } from "#/ui/ListPanelLayout.ts";
import { plural } from "#/ui/plural.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";

import { UpdateAllAgents } from "./AgentUpdate.ts";
import { MachineList } from "./MachineList.ts";
import { MachineSettings } from "./MachineSettings.ts";
import { PairMachine } from "./PairMachine.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

const Message = UiSchema.TaggedEnum({ Filtered: { filter: Schema.String } });
export const FleetRoute = AppRoute.subset(["Fleet", "Machine", "Pair"]);

function overview<M>(h: Html.H<M>, fleet: Fleet) {
  const count = fleet.machines.length;
  const online = fleet.machines.filter((machine) => machine.connection._tag === "Online").length;

  return h.div
    .class("mx-auto flex max-w-md flex-col items-center gap-4")
    .children(
      h.div
        .class("grid size-14 place-items-center rounded-xl bg-accent-soft text-accent-text")
        .children(Icon(h, Layers, "size-7")),
      h.h2
        .class("text-2xl font-semibold tracking-tight")
        .children(count ? "Fleet overview" : "No machines paired yet"),
      count === 0
        ? h.p
            .class("text-ink-muted")
            .children("Pair a machine to see its repositories and monitor its status.")
        : [
            h.p
              .class("text-ink-muted")
              .children(
                String(online) +
                  " of " +
                  plural(count, "machine") +
                  " online · " +
                  plural(fleet.repositories.length, "repository", "repositories"),
              ),
            h.p("Select a machine to see its settings and system details."),
            UpdateAllAgents(h, { key: "updates", props: { fleet } }),
          ],
    );
}

export const FleetPage = Html.component({
  name: "FleetPage",
  props: Schema.Struct({ route: FleetRoute }),
  model: Schema.Struct({ filter: Schema.String }),
  message: Message,
  restore: false,
  queries: { fleet: fleetQuery },
}).make({
  init: () => ({ filter: "" }),
  update: { Filtered: ($, { filter }) => $.evolve({ filter }) },
  view: (h, { filter }) => {
    const { route: current } = h.props;
    const fleet = currentFleet(h.queries.fleet);

    const panel = FleetRoute.match(current, {
      Machine: (route) => MachineSettings(h, { key: route.params.machineId, props: { route } }),
      Pair: (route) => PairMachine(h, { props: { route } }),
      Fleet: () => (fleet ? overview(h, fleet) : waitingForHub(h)),
    });

    return ListPanelLayout(h, {
      heading: h.h1
        .attrs({ tabindex: "-1", autofocus: current._tag === "Fleet" ? "" : undefined })
        .class("sr-only")
        .children("Fleet"),
      list: MachineList(h, {
        fleet,
        route: current,
        filter,
        filtered: (value) => Message.Filtered({ filter: value }),
      }),
      layout: current._tag === "Fleet" ? "centered" : "padded",
      panel: [
        current._tag !== "Fleet" &&
          h.a
            .attr("href", AppRoute.Fleet.href())
            .class("inline-flex min-h-9 items-center gap-2 text-ink-muted hover:text-ink")
            .children(Icon(h, ArrowLeft), "All machines"),
        panel,
      ],
    });
  },
});
