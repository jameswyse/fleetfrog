import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

import { chevron } from "#/ui/disclosureRow.ts";
import { MachineLabel, type PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";
import { ProjectLabel } from "#/ui/ProjectLabel.ts";
import { sectionHeading } from "#/ui/sectionBand.ts";

import { chosenOn, isSelectable, needsProjectFirst } from "./chosenT3Changes.ts";
import { crossedOut, machineCell } from "./machineCell.ts";
import { describeOwnSettings, describeUpdate, summarise } from "./t3ProjectCopy.ts";

import type { Html } from "effect/ui/html";

import type {
  PlannedFolder,
  PlannedT3Change,
  PlannedT3Project,
  T3ProjectsPlan,
} from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";

const partlyTicked = Mount.make(
  "PartlyTicked",
  { args: { partly: Schema.Boolean } },
  (input: HTMLInputElement, _args, changes) =>
    Stream.runForEach(changes, ({ partly }) =>
      Effect.sync(() => {
        input.indeterminate = partly;
      }),
    ).pipe(Effect.as(Component.noop)),
);

const path = "font-mono text-xs whitespace-pre-wrap wrap-anywhere text-ink-muted";

const layouts = [
  {
    machines: 3,
    heading: "hidden @3xl:grid",
    list: "rounded-xl @3xl:rounded-t-none",
    summary: "@3xl:hidden",
    row: "@3xl:grid",
    cell: "hidden @3xl:block",
    details: "@3xl:grid-cols-(--columns) @3xl:gap-x-4 @3xl:ps-12 @3xl:pe-10",
    machine: "@3xl:col-start-(--column)",
    legend: "@3xl:px-0",
    change: "@3xl:-mx-2 @3xl:rounded-md @3xl:px-2",
  },
  {
    machines: 5,
    heading: "hidden @min-[68rem]:grid",
    list: "rounded-xl @min-[68rem]:rounded-t-none",
    summary: "@min-[68rem]:hidden",
    row: "@min-[68rem]:grid",
    cell: "hidden @min-[68rem]:block",
    details:
      "@3xl:grid-cols-[repeat(auto-fit,minmax(20rem,1fr))] @min-[68rem]:grid-cols-(--columns) @min-[68rem]:gap-x-4 @min-[68rem]:ps-12 @min-[68rem]:pe-10",
    machine: "@min-[68rem]:col-start-(--column)",
    legend: "@min-[68rem]:px-0",
    change: "@min-[68rem]:-mx-2 @min-[68rem]:rounded-md @min-[68rem]:px-2",
  },
  {
    machines: 8,
    heading: "hidden @min-[86rem]:grid",
    list: "rounded-xl @min-[86rem]:rounded-t-none",
    summary: "@min-[86rem]:hidden",
    row: "@min-[86rem]:grid",
    cell: "hidden @min-[86rem]:block",
    details:
      "@3xl:grid-cols-[repeat(auto-fit,minmax(20rem,1fr))] @min-[86rem]:grid-cols-(--columns) @min-[86rem]:gap-x-4 @min-[86rem]:ps-12 @min-[86rem]:pe-10",
    machine: "@min-[86rem]:col-start-(--column)",
    legend: "@min-[86rem]:px-0",
    change: "@min-[86rem]:-mx-2 @min-[86rem]:rounded-md @min-[86rem]:px-2",
  },
];

const stacked = {
  heading: "hidden",
  list: "rounded-xl",
  summary: "",
  row: "",
  cell: "hidden",
  details: "@3xl:grid-cols-[repeat(auto-fit,minmax(20rem,1fr))]",
  machine: "",
  legend: "",
  change: "",
};

type Layout = typeof stacked;

const columnGrid = "grid-cols-(--columns) gap-x-4";

interface Options<M> {
  readonly machines: readonly PicturedMachine[];
  readonly flipped: ReadonlySet<string>;
  readonly open: ReadonlySet<string>;
  readonly onOpen: (projectId: string) => M;
  readonly onTick: (changes: readonly PlannedT3Change[], ticked: boolean) => M;
}

function folderLines<M>(h: Html.H<M>, folders: readonly PlannedFolder[]) {
  return folders.map((folder) =>
    h.span
      .key(folder.path)
      .class("block")
      .children(
        h.span.class(path).children(folder.path),
        folder.repository === null &&
          h.span.class("text-xs text-ink-muted").children(" · Not a repo"),
      ),
  );
}

export function changeDetails<M>(h: Html.H<M>, change: PlannedT3Change) {
  const note = (text: string | null) => text && h.span.class("block text-ink-muted").children(text);

  switch (change._tag) {
    case "Add":
      return [
        h.span.class("block font-medium").children("Add project"),
        ...folderLines(h, change.folders),
        note(change.beside && `T3 Code project “${change.beside}” already has some of its repos.`),
      ];
    case "Update":
      return [
        h.span.class("block font-medium").children(describeUpdate(change)),
        ...folderLines(h, change.folders),
        note(change.holdsOtherRepositories ? "It also has repos from outside this project." : null),
      ];
    case "Archive":
      return [
        h.span.class("block font-medium").children(`Archive “${change.title}”`),
        ...change.folders.map((folder) => h.span.key(folder).class("block", path).children(folder)),
        note(change.unfinished ? "Unfinished threads stay under this project." : null),
        note(describeOwnSettings(change.ownSettings)),
      ];
    case "FolderTaken":
      return [
        h.span.class("block font-medium").children("Can't add project"),
        note(`Its folder already belongs to T3 Code project “${change.by}”.`),
      ];

    default: {
      const exhaustive: never = change;

      return exhaustive;
    }
  }
}

function machineChanges<M>(
  h: Html.H<M>,
  project: PlannedT3Project,
  columns: T3ProjectsPlan["machines"],
  layout: Layout,
  { machines, flipped, onTick }: Options<M>,
) {
  return project.machines.map((machine) => {
    const { machineId, changes } = machine;
    const column = columns.findIndex((each) => each.machineId === machineId);
    const name = columns[column]?.label ?? "a machine";
    const chosen = new Set(chosenOn(machine, flipped).map(({ key }) => key));

    return h.fieldset
      .key(machineId)
      .style({ "--column": String(column + 2) })
      .class("min-w-0", layout.machine)
      .children(
        h.legend
          .class("px-3 pt-2 font-semibold sm:px-4", layout.legend)
          .children(
            MachineLabel(h, { key: project.projectId + machineId, id: machineId, machines, name }),
          ),
        changes.map((change, index) =>
          h.label
            .key("key" in change ? change.key : String(index))
            .class(
              "flex min-h-11 items-start gap-3 px-3 py-2.5 sm:px-4",
              layout.change,
              isSelectable(change) && "cursor-pointer hover:bg-fill-hover",
            )
            .children(
              isSelectable(change)
                ? h.input
                    .attr("type", "checkbox")
                    .class("mt-0.5 size-4 shrink-0 scroll-mb-28 accent-accent")
                    .disabled(needsProjectFirst(machine, change, flipped))
                    .checked(chosen.has(change.key))
                    .on("change", ({ checked }) => onTick([change], checked))
                : h.span.class("size-4 shrink-0"),
              h.span
                .class("min-w-0 flex-1 space-y-0.5 wrap-anywhere")
                .children(changeDetails(h, change)),
            ),
        ),
      );
  });
}

export function planRows<M>(h: Html.H<M>, plan: T3ProjectsPlan, options: Options<M>) {
  const { flipped, open, onOpen, onTick } = options;
  const labels = new Map<string, string>(plan.machines.map((each) => [each.machineId, each.label]));
  const machineName = (machineId: string) => labels.get(machineId) ?? "a machine";

  const changed = new Set<string>(
    plan.projects.flatMap(({ machines }) => machines.map(({ machineId }) => machineId)),
  );

  const columns = plan.machines.filter(({ machineId }) => changed.has(machineId));
  const layout = layouts.find(({ machines }) => columns.length <= machines) ?? stacked;

  const heading = h.div
    .attr("aria-hidden", "true")
    .class(sectionHeading, layout.heading, columnGrid, "min-h-10.5 ps-12 pe-10 font-medium")
    .children(
      h.span.children("Project"),
      columns.map(({ machineId, label }) =>
        h.span
          .key(machineId)
          .class("min-w-0")
          .children(
            MachineLabel(h, {
              key: "column-" + machineId,
              id: machineId,
              machines: options.machines,
              name: label,
            }),
          ),
      ),
    );

  const list = h.ul
    .attr("aria-label", "Projects to sync")
    .class("divide-y divide-line overflow-hidden border border-line bg-surface", layout.list)
    .children(
      plan.projects.map((project) => {
        const { projectId, name, icon, color, machines } = project;
        const changes = machines.flatMap((machine) => machine.changes);
        const selectable = changes.filter(isSelectable).length;

        const ticked = new Set<PlannedT3Change>(
          machines.flatMap((machine) => chosenOn(machine, flipped)),
        );

        const chosen = ticked.size;
        const archives = [...ticked].filter((change) => change._tag === "Archive");

        const summaryOf = (matches: (change: PlannedT3Change) => boolean) =>
          summarise(
            {
              ...project,
              machines: machines.map((machine) => ({
                ...machine,
                changes: machine.changes.filter(matches),
              })),
            },
            machineName,
          );

        const offered = summaryOf(
          (change) => isSelectable(change) && (chosen === 0 || ticked.has(change)),
        );

        const blocked = summaryOf((change) => !isSelectable(change));
        const isOpen = open.has(projectId);
        const details = "t3-changes-" + projectId;

        return h.li.key(projectId).children(
          h.div.class("flex items-stretch hover:bg-fill-hover").children(
            h.label
              .class("flex w-10 shrink-0 cursor-pointer items-center justify-center sm:w-12")
              .children(
                h.input
                  .attrs({ type: "checkbox", "aria-label": "Sync " + name })
                  .class("size-4 scroll-mb-28 accent-accent disabled:invisible")
                  .disabled(selectable === 0)
                  .checked(chosen > 0)
                  .onMount(partlyTicked({ partly: chosen > 0 && chosen < selectable }))
                  .on("change", () => onTick(changes, chosen < selectable)),
              ),
            h.button
              .attrs({
                type: "button",
                "aria-expanded": isOpen ? "true" : "false",
                "aria-controls": isOpen ? details : undefined,
              })
              .class(
                "flex min-h-12 min-w-0 flex-1 cursor-pointer scroll-mb-28 items-center gap-2 py-2 pe-3 text-start focus-visible:-outline-offset-2 sm:pe-4",
              )
              .on("click", () => onOpen(projectId))
              .children(
                h.span.class("min-w-0 flex-1 items-center", layout.row, columnGrid).children(
                  h.span
                    .class("block min-w-0")
                    .children(
                      h.span
                        .class("block font-semibold wrap-anywhere")
                        .children(
                          ProjectLabel(h, projectId, { name, icon, group: { color }, wraps: true }),
                        ),
                      h.span
                        .class("mt-0.5 block text-ink-muted wrap-anywhere", layout.summary)
                        .children(
                          offered && chosen === 0 ? crossedOut(h, offered) : offered,
                          offered && blocked && " · ",
                          blocked,
                        ),
                      !isOpen &&
                        archives.some(({ unfinished }) => unfinished) &&
                        h.span
                          .class("block text-ink-muted")
                          .children("Unfinished threads stay under their old projects."),
                      !isOpen &&
                        archives.some(({ ownSettings }) => describeOwnSettings(ownSettings)) &&
                        h.span
                          .class("block text-ink-muted")
                          .children("Custom settings stay with their old projects."),
                    ),
                  columns.map(({ machineId, label }) => {
                    const machine = machines.find((each) => each.machineId === machineId);

                    return h.span
                      .key(machineId)
                      .class("min-w-0 space-y-0.5 wrap-anywhere", layout.cell)
                      .children(
                        machine && [
                          h.span.class("sr-only").children(`${label}: `),
                          ...machineCell(h, machine, flipped),
                        ],
                      );
                  }),
                ),
                chevron(h, { open: isOpen }),
              ),
          ),
          isOpen &&
            h.div
              .attr("id", details)
              .class("border-t border-line bg-canvas pb-1 sm:ps-8 @3xl:grid", layout.details)
              .children(machineChanges(h, project, columns, layout, options)),
        );
      }),
    );

  return h.div
    .class("@container")
    .style({ "--columns": `repeat(${columns.length + 1}, minmax(0, 1fr))` })
    .attr("data-color", "none")
    .children(heading, list);
}
