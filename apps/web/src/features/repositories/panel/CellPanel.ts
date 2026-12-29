import { Schema } from "effect";
import { UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { makeTabs } from "#/ui/Tabs.ts";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { Machine, Repository, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { outlineCell } from "@fleetfrog/protocol/domain/workingTrees";

import { cellFor } from "../cellSummary.ts";
import { originalRepositories } from "../renamedRepositories.ts";
import { RepositoryActions } from "../RepositoryActions.ts";
import { RepositoryFleet } from "../repositoryFleet.ts";
import { RepositorySelection } from "../RepositorySelection.ts";
import { AboutTab } from "./AboutTab.ts";
import { CloneSections } from "./CloneSections.ts";
import { PanelHeader } from "./PanelHeader.ts";
import { RepositoryLink } from "./RepositoryLink.ts";
import { WorkingTreesTab } from "./WorkingTreesTab.ts";

export const CellTab = Schema.Literals(["working-trees", "about"]);
const Tabs = makeTabs(CellTab);

const tabs = [
  { value: "working-trees", label: "Working trees" },
  { value: "about", label: "About" },
] as const;

export const PanelEvents = UiSchema.TaggedEnum({
  Selected: { ...RepositorySelection.fields, summarySection: Schema.optionalKey(Schema.String) },
  ChosePath: { path: Schema.String },
  ChoseTab: { tab: CellTab },
  Closed: {},
});

export const CellPanel = Html.component({
  name: "CellPanel",
  props: Schema.Struct({
    fleet: RepositoryFleet,
    receivedAt: Schema.DateTimeUtc,
    repository: Repository,
    selectedKey: Schema.optionalKey(RepositoryKey),
    machine: Machine,
    path: Schema.NullOr(Schema.String),
    tab: CellTab,
    admin: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Null,
  message: PanelEvents,
  events: PanelEvents,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const { fleet, repository: row, selectedKey, machine, path, tab } = h.props;
    const originals = originalRepositories(fleet, row);

    const copies = originals.filter((repo) =>
      repo.checkouts.some(({ machineId }) => machineId === machine.id),
    );

    const repository =
      copies.find((repo) =>
        repo.checkouts.some(
          ({ machineId, checkout }) => machineId === machine.id && checkout.path === path,
        ),
      ) ??
      (copies.length ? copies : originals).find(({ key }) => key === selectedKey) ??
      copies[0] ??
      originals[0] ??
      row;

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
        page: true,
        focusKey: entry === undefined ? "missing" : "present",
        title: [
          h.span.class("flex min-w-0 items-center gap-1.5 text-ink-muted").children(
            h.button
              .attrs({ type: "button", title: "Show it on every machine" })
              .on("click", PanelEvents.Selected({ repository: repository.key, machine: null }))
              .class(
                "flex min-w-0 items-center gap-1.5 rounded underline-offset-2 hover:text-ink hover:underline",
              )
              .children(
                h.span.class("max-md:wrap-anywhere md:truncate").children(repository.label),
              ),
          ),
          h.span.attr("aria-hidden", "true").class("font-normal text-ink-muted").children("/"),
          h.span
            .class("flex min-w-0 shrink-0 items-center gap-1.5 max-md:shrink")
            .children(
              MachineGlyph(h, { key: machine.id, machine }),
              h.span.class("max-md:wrap-anywhere md:truncate").children(machineLabel(machine)),
              machine.connection._tag === "Offline" &&
                h.span.class("font-normal text-ink-muted").children("(offline)"),
            ),
        ],
        subtitle: h.span
          .class(
            "flex min-w-0 flex-wrap items-center gap-x-3 max-md:[&_a]:my-0 max-md:[&_a]:inline-flex max-md:[&_a]:min-h-11 max-md:[&_a]:items-center",
          )
          .children(
            RepositoryLink(h, { identity: repository.identity }),
            copies
              .filter(({ key }) => key !== repository.key)
              .map(({ key, label }) =>
                h.button
                  .key(key)
                  .attr("type", "button")
                  .class("min-h-9 text-accent-text hover:underline")
                  .on("click", PanelEvents.Selected({ repository: key, machine: machine.id }))
                  .children(`Open ${label}`),
              ),
            h.props.admin &&
              entry &&
              h.a
                .attr(
                  "href",
                  AppRoute.CleanUp.href({
                    search: { machine: machine.id, q: repository.label },
                  }),
                )
                .class("text-accent-text hover:underline")
                .children("Clean up"),
            fetchedAt !== null &&
              h.span
                .class("hidden shrink-0 md:inline")
                .children(
                  "Fetched ",
                  RelativeTime(h, { key: "fetched", props: { at: fetchedAt } }),
                ),
          ),
        actions: RepositoryActions(h, {
          key: repository.key,
          props: { fleet, repository: row, cloneFrom: repository.key },
        }),
        tabs: list,
        onClose: PanelEvents.Closed(),
      });

    if (entry === undefined) {
      return h.div.children(
        header(),
        h.div
          .class("mx-auto max-w-2xl px-4 py-6")
          .children(CloneSections(h, { key: machine.id, props: { fleet, repository, machine } })),
      );
    }

    return Tabs(h, {
      key: "tabs",
      label: "Repository on this machine",
      tabs,
      current: tab,
      onChoose: (value) => PanelEvents.ChoseTab({ tab: value }),
      header,
      content: h.div.class("px-4 pb-6 sm:px-6", tab === "about" && "mx-auto max-w-3xl").children(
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
    });
  },
});
