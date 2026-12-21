import { Schema } from "effect";
import { UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { makeTabs } from "effect/ui/kit";

import { MachineKindIcon } from "#/ui/Icon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import {
  Fleet,
  Machine,
  Repository,
  machineKind,
  machineLabel,
} from "@fleetfrog/protocol/domain/fleet";

import { cellFor } from "../../projects/cellSummary.ts";
import { outlineCell } from "../../projects/workingTrees.ts";
import { RepositoryActions } from "../RepositoryActions.ts";
import { RepositorySelection } from "../RepositorySelection.ts";
import { AboutTab } from "./AboutTab.ts";
import { CloneSections } from "./CloneSections.ts";
import { PanelHeader } from "./PanelHeader.ts";
import { RepositoryLink } from "./RepositoryLink.ts";
import { WorkingTreesTab } from "./WorkingTreesTab.ts";

export const CellTab = Schema.Literals(["working-trees", "about"]);
const Tabs = makeTabs({ value: CellTab });

const tabs = [
  { value: "working-trees", label: "Working trees" },
  { value: "about", label: "About" },
] as const;

export const PanelEvents = UiSchema.TaggedEnum({
  Selected: RepositorySelection.fields,
  ChosePath: { path: Schema.String },
  ChoseTab: { tab: CellTab },
  Closed: {},
});

export const CellPanel = Html.component({
  name: "CellPanel",
  props: Schema.Struct({
    fleet: Fleet,
    receivedAt: Schema.DateTimeUtc,
    repository: Repository,
    machine: Machine,
    path: Schema.NullOr(Schema.String),
    tab: CellTab,
  }),
  model: Schema.Null,
  message: PanelEvents,
  events: PanelEvents,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const { fleet, repository, machine, path, tab } = h.props;
    const cell = cellFor(repository, machine.id);
    const entry = cell?.entries.find(({ checkout }) => checkout.path === path) ?? cell?.primary;
    const ignoredBranches = fleet.cleanup.ignoredBranches;
    const clones = cell === null ? [] : outlineCell({ entries: cell.entries, ignoredBranches });

    const fetchedAt =
      entry === undefined
        ? null
        : (clones.find((clone) => clone.path === clonePath(entry.checkout))?.anchor?.git
            .lastFetchedAt ?? null);

    const header = (list?: View.Content<typeof PanelEvents.Type>) =>
      PanelHeader(h, {
        focusKey: entry === undefined ? "missing" : "present",
        title: [
          h.span.class("flex min-w-0 items-center gap-1.5 text-ink-muted").children(
            h.button
              .attrs({ type: "button", title: "Show it on every machine" })
              .on("click", PanelEvents.Selected({ repository: repository.key, machine: null }))
              .class(
                "flex min-w-0 items-center gap-1.5 rounded underline-offset-2 hover:text-ink hover:underline",
              )
              .children(h.span.class("truncate").children(repository.label)),
          ),
          h.span.attr("aria-hidden", "true").class("font-normal text-ink-muted").children("/"),
          h.span
            .class("flex min-w-0 shrink-0 items-center gap-1.5")
            .children(
              MachineKindIcon(h, machineKind(machine)),
              h.span.class("truncate").children(machineLabel(machine)),
              machine.connection._tag === "Offline" &&
                h.span.class("font-normal text-ink-muted").children("(offline)"),
            ),
        ],
        subtitle: h.span
          .class("flex min-w-0 items-center gap-1.5")
          .children(
            RepositoryLink(h, { identity: repository.identity }),
            fetchedAt !== null &&
              h.span
                .class("shrink-0")
                .children(
                  "· Fetched ",
                  RelativeTime(h, { key: "fetched", props: { at: fetchedAt } }),
                ),
          ),
        actions: RepositoryActions(h, { key: repository.key, props: { fleet, repository } }),
        tabs: list,
        onClose: PanelEvents.Closed(),
      });

    if (entry === undefined) {
      return h.div.children(
        header(),
        h.div
          .class("space-y-3 px-4 pb-6")
          .children(CloneSections(h, { key: machine.id, props: { fleet, repository, machine } })),
      );
    }

    return Tabs(h, {
      key: "tabs",
      props: { tabs, value: tab, activateOnFocus: true, loopFocus: true },
      onEmit: { Selected: ({ value }) => PanelEvents.ChoseTab({ tab: value }) },
      view: (p) =>
        p.root(h.div).children(
          header(
            p
              .list(h.div.attr("aria-label", "Repository on this machine").class("flex gap-4"))
              .children(
                tabs.map(({ value, label }) =>
                  p
                    .tab({
                      element: h.button.class(
                        "-mb-px flex min-h-10 items-center gap-1.5 border-b-2 border-transparent text-sm font-medium text-ink-muted hover:text-ink aria-selected:border-accent aria-selected:text-ink",
                      ),
                      value,
                    })
                    .children(label),
                ),
              ),
          ),
          p
            .panel({
              element: h.div.forward((node) => node.attr("tabindex", undefined)),
              value: tab,
            })
            ?.children(
              h.div.class("px-4 pb-6").children(
                tab === "about"
                  ? AboutTab(h, { repository, machine, clones })
                  : WorkingTreesTab(h, {
                      key: "trees",
                      props: {
                        repository,
                        machine,
                        receivedAt: h.props.receivedAt,
                        ignoredBranches,
                        selectedPath: entry.checkout.path,
                      },
                      onEmit: { ChosePath: (event) => event },
                    }),
              ),
            ),
        ),
    });
  },
});
