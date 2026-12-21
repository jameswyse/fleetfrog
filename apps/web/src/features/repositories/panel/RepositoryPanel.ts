import { Schema } from "effect";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { Fleet } from "@fleetfrog/protocol/domain/fleet";

import { RepositorySelection, selectionKey } from "../RepositorySelection.ts";
import { AcrossMachines } from "./AcrossMachines.ts";
import { CellPanel, CellTab, PanelEvents } from "./CellPanel.ts";
import { FleetOverview } from "./FleetOverview.ts";
import { headingId, PanelHeader } from "./PanelHeader.ts";
import { panelQueries, isAdmin, runsOf } from "./panelQueries.ts";

export const repositoryPanelId = "repository-panel";

export const RepositoryPanel = Html.component({
  name: "RepositoryPanel",
  props: Schema.Struct({
    fleet: Fleet,
    receivedAt: Schema.DateTimeUtc,
    selection: Schema.NullOr(RepositorySelection),
    path: Schema.NullOr(Schema.String),
    tab: CellTab,
  }),
  model: Schema.Null,
  message: PanelEvents,
  events: PanelEvents,
  queries: panelQueries,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const { fleet, selection, path, tab } = h.props;

    const aside = h.aside
      .attrs({ id: repositoryPanelId, "aria-labelledby": headingId })
      .class(
        "overflow-y-auto overscroll-contain bg-surface lg:w-[30rem] lg:shrink-0 lg:border-s lg:border-line",
      );

    const admin = isAdmin(h.queries.session);
    const onSelect = (value: RepositorySelection) => PanelEvents.Selected(value);

    if (selection === null) {
      return aside
        .class("relative hidden lg:block")
        .children(FleetOverview(h, { fleet, admin, onSelect }));
    }

    const panel = aside.class("fixed inset-0 z-10 lg:relative lg:inset-auto lg:z-auto");
    const repository = fleet.repositories.find(({ key }) => key === selection.repository);
    const machine = fleet.machines.find(({ id }) => id === selection.machine);
    const key = selectionKey(selection);
    const onClose = PanelEvents.Closed();

    if (repository === undefined) {
      const archived = fleet.archive.some((item) => item.key === selection.repository);

      return panel.children(
        PanelHeader(h, {
          focusKey: key,
          title: archived ? "Repository archived" : "Repository not found",
          onClose,
        }),
        h.p
          .class("px-5 text-sm text-ink-muted")
          .children(
            archived
              ? [
                  "Every checkout of it is in the Archive folder.",
                  admin &&
                    h.a
                      .attr("href", AppRoute.Archive.href())
                      .class("text-accent-text underline-offset-2 hover:underline")
                      .children(" See the archive"),
                ]
              : "No machine has it any more, or it was matched with another repository.",
          ),
      );
    }

    return panel.children(
      machine === undefined
        ? AcrossMachines(h, { fleet, repository, runs: runsOf(h.queries.runs), onSelect, onClose })
        : CellPanel(h, {
            key,
            props: { fleet, receivedAt: h.props.receivedAt, repository, machine, path, tab },
            onEmit: (event) => event,
          }),
    );
  },
});
