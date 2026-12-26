import { Equal, Schema, Struct } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { ListPanelLayout } from "#/ui/ListPanelLayout.ts";
import { notice } from "#/ui/notice.ts";
import { Machine } from "@fleetfrog/protocol/domain/fleet";

import { CompareVersions } from "./CompareVersions.ts";
import { FleetOverview, OverviewRoute } from "./FleetOverview.ts";
import { copySshCommand, machineOutcomes, Rescan } from "./machineCommands.ts";
import { MachinePage } from "./MachinePage.ts";
import { MachineRequest } from "./machineRequests.ts";
import { MachineSidebar } from "./MachineSidebar.ts";
import { PairMachine } from "./PairMachine.ts";
import { RemoveMachineDialog } from "./RemoveMachineDialog.ts";

export const FleetRoute = AppRoute.subset(["Fleet", "Machine", "Pair"]);

const Message = UiSchema.TaggedEnum({
  ChangedRoute: { previous: FleetRoute },
  Requested: { request: MachineRequest },
  ...machineOutcomes,
  CancelledRemoval: {},
  RemovedMachine: {},
});

const headingRef = Html.ref("Fleet heading", "h1");

const rescan = notice("rescan");
const sshCopy = notice("ssh-copy");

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
  model: Schema.Struct({ overview: OverviewRoute, removing: Schema.NullOr(Machine) }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  children: ({ model, props: { route, owner } }) => ({
    overview: Component.child(FleetOverview, {
      props: { route: overviewRoute(model, route), owner, shown: route._tag === "Fleet" },
      onEmit: (request) => Message.Requested({ request }),
    }),
  }),
})
  .make({
    init: ({ props }) => ({
      overview: overviewRoute({ overview: AppRoute.Fleet() }, props.route),
      removing: null,
    }),
    onPropsChange: ({ route }, previous) =>
      Equal.equals(route, previous.route)
        ? undefined
        : Message.ChangedRoute({ previous: previous.route }),
    update: {
      ChangedRoute: ($, { previous }) =>
        $.evolve({
          overview: overviewWithoutComparison(overviewRoute($.model, previous)),
          removing: null,
        }),
      Requested: ($, { request }) =>
        MachineRequest.match(request, {
          RequestedRescan: ({ machineId }) =>
            $.send(ToastProvider, rescan.cleared).run(Rescan.make({ machineId })),
          CopiedSshCommand: ({ command }) => $.run(copySshCommand.make({ command })),
          RequestedRemoval: ({ machine }) => $.evolve({ removing: machine }),
        }),
      RescanAccepted: ($) => $.send(ToastProvider, rescan.confirmed("Rescan requested")),
      RescanFailed: ($, { message }) => $.send(ToastProvider, rescan.failed(message)),
      CopyFinished: ($, { command, copied }) =>
        $.send(
          ToastProvider,
          copied
            ? sshCopy.confirmed(`Copied "${command}"`)
            : sshCopy.failed(`Couldn't copy. To connect, run ${command}`),
        ),
      CancelledRemoval: ($) => $.evolve({ removing: null }),
      RemovedMachine: ($) => {
        const { route } = $.props;
        const { overview, removing } = $.model;
        const removed = $.evolve({ removing: null });

        return route._tag === "Machine" && route.params.machineId === removing?.id
          ? removed.run(Command.asNoop(Router.push(AppRoute, overview)))
          : removed.run(HtmlCommand.focus(headingRef, () => Component.noop));
      },
    },
    view: (h, { overview, removing }) => {
      const { route: current, owner } = h.props;
      const rescanning = h.isRunning(Rescan);

      const heading = h.h1
        .ref(headingRef)
        .attrs({ tabindex: "-1", autofocus: current._tag === "Fleet" ? "" : undefined })
        .class("sr-only")
        .children("Fleet");

      const comparison =
        current._tag !== "Pair" &&
        current.search.compare === true &&
        CompareVersions(h, { key: "compare", props: { closesTo: withoutComparison(current) } });

      const removal =
        removing !== null &&
        RemoveMachineDialog(h, {
          key: "remove",
          props: { machine: removing },
          onEmit: (event) => event,
        });

      if (current._tag === "Fleet") {
        return h.div
          .class("flex flex-1 flex-col")
          .children(heading, h.children.overview(), comparison, removal);
      }

      return ListPanelLayout(h, {
        heading,
        list: MachineSidebar(h, {
          key: "machines",
          props: {
            open: current._tag === "Machine" ? current : null,
            owner,
            overviewUrl: AppRoute.print(overview),
          },
          onEmit: (request) => Message.Requested({ request }),
        }),
        layout: "padded",
        panel: [
          current._tag === "Machine"
            ? MachinePage(h, {
                key: current.params.machineId,
                props: { route: current, owner, rescanning, removing },
                onEmit: (request) => Message.Requested({ request }),
              })
            : PairMachine(h, {
                key: current.search.machine ?? "new",
                props: { route: current },
              }),
          comparison,
          removal,
        ],
      });
    },
  })
  .pipe(Component.provide(Rescan.layer));
