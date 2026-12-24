import { Schema } from "effect";
import { Html } from "effect/ui/html";

import { isAdmin } from "#/rpc/viewerRole.ts";

import { RepositoryFleet } from "../repositoryFleet.ts";
import { RepositorySelection, selectionKey } from "../RepositorySelection.ts";
import { AcrossMachines } from "./AcrossMachines.ts";
import { CellPanel, CellTab, PanelEvents } from "./CellPanel.ts";
import { FleetOverview } from "./FleetOverview.ts";
import { missingRepository } from "./missingRepository.ts";
import { headingId, PanelHeader } from "./PanelHeader.ts";
import { panelQueries, runsOf } from "./panelQueries.ts";

export const repositoryPanelId = "repository-panel";

export const RepositoryPanel = Html.component({
  name: "RepositoryPanel",
  props: Schema.Struct({
    fleet: RepositoryFleet,
    receivedAt: Schema.DateTimeUtc,
    selection: Schema.NullOr(RepositorySelection),
    path: Schema.NullOr(Schema.String),
    tab: CellTab,
    summary: Schema.Boolean,
  }),
  model: Schema.Null,
  message: PanelEvents,
  events: PanelEvents,
  queries: panelQueries,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const { fleet, selection, path, tab, summary } = h.props;

    const aside = h.aside
      .attrs({ id: repositoryPanelId, "aria-labelledby": headingId })
      .class(
        "overflow-y-auto overscroll-contain bg-surface lg:w-[30rem] lg:shrink-0 lg:border-s lg:border-line",
      );

    const admin = isAdmin(h.queries.session);
    const onSelect = (value: RepositorySelection) => PanelEvents.Selected(value);

    const onClose = PanelEvents.Closed();
    const panel = aside.class("fixed inset-0 z-10 lg:relative lg:inset-auto lg:z-auto");

    if (selection === null) {
      return (summary ? panel : aside.class("relative hidden lg:block")).children(
        FleetOverview(h, { fleet, admin, onSelect, onClose: summary ? onClose : null }),
      );
    }

    const repository = fleet.repositories.find(({ key }) => key === selection.repository);
    const machine = fleet.machines.find(({ id }) => id === selection.machine);
    const key = selectionKey(selection);

    if (repository === undefined) {
      const { title, reason } = missingRepository(h, {
        fleet,
        repository: selection.repository,
        admin,
      });

      return panel.children(
        PanelHeader(h, { focusKey: key, title, onClose }),
        h.div.class("px-5").children(reason),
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
