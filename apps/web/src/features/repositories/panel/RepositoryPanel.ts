import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { isAdmin } from "#/rpc/viewerRole.ts";
import { RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

import { rowFor } from "../renamedRepositories.ts";
import { RepositoryFleet } from "../repositoryFleet.ts";
import { RepositorySelection, selectionKey } from "../RepositorySelection.ts";
import { AcrossMachines } from "./AcrossMachines.ts";
import { CellPanel, CellTab, PanelEvents } from "./CellPanel.ts";
import { FleetOverview } from "./FleetOverview.ts";
import { missingRepository } from "./missingRepository.ts";
import { headingId, PanelHeader } from "./PanelHeader.ts";
import { panelQueries, runsOf } from "./panelQueries.ts";

export const repositoryPanelId = "repository-panel";

const Message = UiSchema.TaggedEnum({
  Emitted: { event: PanelEvents },
  Expanded: { section: Schema.String },
});

const emitted = (event: typeof PanelEvents.Type) => Message.Emitted({ event });

export const RepositoryPanel = Html.component({
  name: "RepositoryPanel",
  props: Schema.Struct({
    fleet: RepositoryFleet,
    hidden: RepositoryLayout.fields.hidden,
    receivedAt: Schema.DateTimeUtc,
    selection: Schema.NullOr(RepositorySelection),
    path: Schema.NullOr(Schema.String),
    tab: CellTab,
    summary: Schema.Boolean,
  }),
  model: Schema.Struct({ expanded: Schema.Array(Schema.String) }),
  message: Message,
  events: PanelEvents,
  queries: panelQueries,
}).make({
  init: () => ({ expanded: [] }),
  update: {
    Emitted: ($, { event }) => $.emit(event),
    Expanded: ($, { section }) => $.evolve({ expanded: (sections) => [...sections, section] }),
  },
  view: (h, { expanded }) => {
    const { fleet, selection, path, tab, summary } = h.props;

    const aside = h.aside
      .attrs({ id: repositoryPanelId, "aria-labelledby": headingId })
      .class(
        "overflow-y-auto overscroll-contain bg-surface lg:w-[30rem] lg:shrink-0 lg:border-s lg:border-line",
      );

    const admin = isAdmin(h.queries.session);
    const onSelect = (value: RepositorySelection) => emitted(PanelEvents.Selected(value));

    const onClose = emitted(PanelEvents.Closed());
    const panel = aside.class("fixed inset-0 z-10 lg:relative lg:inset-auto lg:z-auto");

    if (selection === null) {
      return (summary ? panel : aside.class("relative hidden lg:block")).children(
        FleetOverview(h, {
          fleet,
          hidden: h.props.hidden ?? [],
          admin,
          expanded,
          onSelect: (value, summarySection) =>
            emitted(PanelEvents.Selected({ ...value, summarySection })),
          onExpand: (section) => Message.Expanded({ section }),
          onClose: summary ? onClose : null,
        }),
      );
    }

    const repository = rowFor(fleet, selection.repository);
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
        reason && h.div.class("px-5").children(reason),
      );
    }

    if (machine === undefined) {
      return panel.children(
        AcrossMachines(h, {
          fleet,
          repository,
          admin,
          runs: runsOf(h.queries.runs),
          onSelect,
          onClose,
        }),
      );
    }

    return h.section
      .attrs({ id: repositoryPanelId, "aria-labelledby": headingId })
      .class("min-h-0 min-w-0 flex-1 overflow-y-auto")
      .children(
        h.div.class("mx-auto max-w-repositories").children(
          CellPanel(h, {
            key,
            props: {
              fleet,
              receivedAt: h.props.receivedAt,
              repository,
              selectedKey: selection.repository,
              machine,
              path,
              tab,
              admin,
            },
            onEmit: emitted,
          }),
        ),
      );
  },
});
