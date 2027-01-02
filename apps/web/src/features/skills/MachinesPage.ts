import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleOff,
  Clock,
  CloudOff,
  Monitor,
  Pencil,
  TriangleAlert,
} from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { isOutdated, keepLoaded, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { rowHighlight } from "#/ui/rowHighlight.ts";
import { machineLabel, type Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { isInstructionFile, SkillSet } from "@fleetfrog/protocol/skills/skillSet";

import { FilterBar } from "../overview/filters/FilterBar.ts";
import { singleFilter } from "../overview/filters/pageFilters.ts";
import { describeLoadFailure } from "../projects/problemFields.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { machineSkillStatus, ownMachines, problemKinds } from "./machineSkillStatus.ts";
import { ReadMachineSkills, refreshSkills } from "./readSkillSet.ts";
import { card, installedAt, secondaryLink, textLink, versionName } from "./skillLabels.ts";

import type { View } from "effect/ui";
import type { IconNode } from "lucide";

import type { MachineSkills } from "@fleetfrog/protocol/skills/installedSkills";
import type { ItemName } from "@fleetfrog/protocol/skills/skillSet";

import type {
  ItemLines,
  MachineSkillStatus,
  MachineSkillStatusName,
  ProblemKind,
} from "./machineSkillStatus.ts";

const Attention = Schema.Literal("attention");

const Message = UiSchema.TaggedEnum({
  Filtered: { show: Schema.optional(Attention) },
  Retried: {},
  ShowedAll: {},
  Toggled: { machine: MachineId },
});
type H = Html.H<typeof Message.Type>;

interface Row {
  readonly machine: Machine;
  readonly reported: MachineSkills | undefined;
  readonly state: MachineSkillStatus;
}

const heading = Html.ref("Machines", "h2");

const statuses = {
  UpToDate: { label: "Up to date", icon: CircleCheck, tone: "text-clean" },
  Offline: { label: "Offline", icon: CloudOff, tone: "text-ink-muted" },
  Waiting: { label: "Waiting", icon: Clock, tone: "text-sync" },
  Edited: { label: "Edited", icon: Pencil, tone: "text-changes" },
  Clash: { label: "Clash", icon: TriangleAlert, tone: "text-danger" },
  Failed: { label: "Couldn't install", icon: CircleAlert, tone: "text-danger" },
  NotSyncing: { label: "Not syncing", icon: CircleOff, tone: "text-ink-muted" },
} satisfies Record<
  MachineSkillStatusName,
  { readonly label: string; readonly icon: IconNode; readonly tone: string }
>;

const columns =
  "grid items-center gap-x-4 px-4 grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(10rem,1fr)_4.5rem_9rem_minmax(0,1.4fr)] lg:grid-cols-[minmax(12rem,1fr)_5rem_9rem_minmax(0,1.6fr)_8rem]";

const itemLink = (h: H, name: ItemName) =>
  h.a
    .attr("href", AppRoute.Skill.href({ params: { name } }))
    .class(textLink, "wrap-anywhere")
    .children(name);

const path = (h: H, text: string) => h.code.class("text-[0.8125rem] wrap-anywhere").children(text);

const itemList = (
  h: H,
  items: readonly ItemLines[],
  { named, paths = true }: { readonly named: boolean; readonly paths?: boolean },
) =>
  h.ul
    .class("space-y-1.5")
    .children(
      items.map(({ name, lines }) =>
        h.li
          .key(name)
          .children(
            named && h.p.children(itemLink(h, name)),
            h.ul.children(
              lines.map((line, index) =>
                h.li
                  .key(String(index))
                  .children(paths ? path(h, line) : h.span.class("wrap-anywhere").children(line)),
              ),
            ),
          ),
      ),
    );

const soleItem = (items: readonly ItemLines[]) => (items.length === 1 ? items[0] : undefined);

function problemText(
  h: H,
  kind: ProblemKind,
  items: readonly ItemLines[],
  label: string,
  installedRest: boolean,
): View.Children<typeof Message.Type, never> {
  const only = soleItem(items);
  const subject = only ? itemLink(h, only.name) : "these items";

  switch (kind) {
    case "Failed":
      return [`${label} couldn't install `, subject, "."];

    case "Clash": {
      const count = items.reduce((total, { lines }) => total + lines.length, 0);

      return [
        count === 1
          ? `This path is in the way on ${label}. Move or remove it to let FleetFrog install `
          : `These paths are in the way on ${label}. Move or remove them to let FleetFrog install `,
        subject,
        ".",
      ];
    }

    case "Edited":
      return [
        `${label} kept its own ${only ? "copy" : "copies"} of `,
        subject,
        installedRest ? " and installed the rest of the set. " : ". ",
        "Move or remove ",
        only ? path(h, installedAt(only.name)) : "a copy",
        " to let FleetFrog install the published version.",
      ];

    default: {
      const _exhaustive: never = kind;

      return _exhaustive;
    }
  }
}

function problemDetails(h: H, { problems, restInstalled }: MachineSkillStatus, label: string) {
  const found = problemKinds.filter((kind) => problems[kind].length > 0);
  const onlyEdited = found.length === 1 && found[0] === "Edited";

  return [
    ...found.map((kind) =>
      h.div
        .key(kind)
        .class("space-y-1.5")
        .children(
          h.p.children(problemText(h, kind, problems[kind], label, onlyEdited && restInstalled)),
          itemList(h, problems[kind], {
            named: problems[kind].length > 1,
            paths: kind !== "Failed",
          }),
        ),
    ),
    found.length > 0 &&
      restInstalled &&
      !onlyEdited &&
      h.p.key("rest").children("The rest of the set is installed."),
  ];
}

function notes(h: H, { extras, unlinked, overrides }: MachineSkillStatus, label: string) {
  const skills = unlinked.filter(({ name }) => !isInstructionFile(name));
  const instructions = unlinked.filter(({ name }) => isInstructionFile(name));

  const note = (key: string, text: string, list: View.Content<typeof Message.Type>) =>
    h.div.key(key).class("space-y-1.5 text-ink-muted").children(h.p.children(text), list);

  return [
    skills.length > 0 &&
      note(
        "skills",
        `Claude Code might not use the published ${skills.length === 1 ? "version of this skill" : "versions of these skills"}, because FleetFrog couldn't add links on ${label}.`,
        itemList(h, skills, { named: true }),
      ),
    instructions.length > 0 &&
      note(
        "instructions",
        `Codex might not use the published instructions, because FleetFrog couldn't add links on ${label}.`,
        itemList(h, instructions, { named: true }),
      ),
    overrides.length > 0 &&
      note(
        "overrides",
        `On ${label}, Codex reads ${overrides.length === 1 ? "this file" : "these files"} instead of AGENTS.md.`,
        h.ul.children(
          overrides.map((line, index) => h.li.key(String(index)).children(path(h, line))),
        ),
      ),
    extras.length > 0 &&
      note(
        "extras",
        `FleetFrog didn't install these files on ${label}, so it leaves them in place.`,
        itemList(h, extras, { named: true }),
      ),
  ];
}

function explanation(h: H, { machine, state }: Row, version: number, admin: boolean) {
  const label = machineLabel(machine);

  switch (state.status) {
    case "UpToDate":
      return h.p.children(
        `The installed files match version ${version}. The draft stays on the hub.`,
      );

    case "Waiting":
      return h.p.children(`${label} is installing version ${version}.`);

    case "Offline": {
      const { connection } = machine;
      const upgrades = problemKinds.every((kind) => state.problems[kind].length === 0);

      return h.p.children(
        connection._tag === "Offline" && connection.lastSeenAt !== null
          ? [
              `${label} was last seen `,
              RelativeTime(h, { key: "seen", props: { at: connection.lastSeenAt } }),
              ".",
            ]
          : `${label} is offline.`,
        upgrades && " It will install the latest published set when it reconnects.",
      );
    }

    case "NotSyncing":
      return state.canAllow
        ? [
            h.p
              .key("allow")
              .children(
                `Allow skills on ${label} to install the whole set. These files guide agents that can run commands. Turning syncing off leaves installed files in place.`,
              ),
            admin
              ? h.p.key("permissions").children(
                  h.a
                    .attr("href", AppRoute.AgentSettings.href({ search: { machine: machine.id } }))
                    .class(textLink)
                    .children("Agent permissions"),
                )
              : h.p
                  .key("permissions")
                  .children(
                    "To allow it, run ",
                    h.code.attr("dir", "ltr").children("fleetfrog agent allow skills"),
                    ` on ${label}, or ask an admin to turn it on.`,
                  ),
          ]
        : h.p.children(`The FleetFrog agent on ${label} can't install skills.`);

    case "Failed":
    case "Clash":
    case "Edited":
      return null;

    default: {
      const _exhaustive: never = state.status;

      return _exhaustive;
    }
  }
}

function emptyState(
  h: H,
  {
    title,
    text,
    link,
  }: {
    readonly title: string;
    readonly text: string;
    readonly link: { readonly href: string; readonly label: string } | false;
  },
) {
  return h.div
    .class("flex flex-col items-center gap-4 px-4 py-20 text-center text-sm")
    .children(
      Icon(h, Monitor, "size-9 text-ink-muted"),
      h.h2.class("text-base font-semibold").children(title),
      h.p.class("max-w-md text-ink-muted").children(text),
      link && h.a.attr("href", link.href).class(secondaryLink).children(link.label),
    );
}

export const MachinesPage = Html.component({
  name: "SkillsMachines",
  props: Schema.Struct({
    owner: Schema.String,
    route: AppRoute.subset(["SkillsMachines"]),
    set: SkillSet,
    admin: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Message,
  queries: {
    fleet: fleetQuery,
    reports: {
      query: ReadMachineSkills,
      args: ({ props }) => ({ owner: props.owner }),
    },
  },
})
  .make({
    init: () => null,
    update: {
      Filtered: ($, { show }) =>
        $.run(Router.patchSearch(AppRoute, $.props.route, { show }).pipe(Command.asNoop)),
      Retried: ($) => $.run(refreshSkills.make({})),
      ShowedAll: ($) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { show: undefined }).pipe(Command.asNoop),
          HtmlCommand.focus(heading, () => Component.noop),
        ),
      Toggled: ($, { machine }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            machine: $.props.route.search.machine === machine ? undefined : machine,
          }).pipe(Command.asNoop),
        ),
    },
    view: (h) => {
      const {
        route,
        set: { published },
        admin,
      } = h.props;

      const { show, machine: opened } = route.search;

      if (published === null) {
        return emptyState(h, {
          title: "Nothing is published yet",
          text: "Machines that allow skills install the whole set once you publish it.",
          link: { href: AppRoute.SkillsDraft.href(), label: "View draft" },
        });
      }

      const owned = loadedValue(h.queries.reports);
      const fleet = currentFleet(h.queries.fleet);

      const problem = describeLoadFailure(
        failureOf(keepLoaded(h.queries.reports)),
        "skills on your machines",
      );

      if (problem !== null) {
        return h.p.attr("role", "alert").class("text-sm text-danger").children(problem);
      }

      if (owned === null || fleet === null) {
        return paneLoadingMark(h, "Hub");
      }

      const machines = ownMachines(fleet.machines, owned);

      const outdated =
        isOutdated([h.queries.reports]) &&
        h.div
          .key("outdated")
          .attr("role", "status")
          .class("flex flex-wrap items-center gap-3 text-sm text-ink-muted")
          .children(
            h.p.children("Couldn’t refresh these machines. They may be out of date."),
            Button(h, {
              size: "compact",
              disabled: h.queries.reports.waiting,
              focusableWhenDisabled: true,
              onPress: Message.Retried(),
            }).children("Try again"),
          );

      if (machines.length === 0) {
        return h.div.class("space-y-4").children(
          outdated,
          emptyState(h, {
            title: "No machines yet",
            text: admin
              ? "Add a machine, then allow skills on it to install the published set."
              : "Ask an admin to add a machine for you. It installs the published set once skills are allowed on it.",
            link: admin && { href: AppRoute.Pair.href(), label: "Add machine" },
          }),
        );
      }

      const reportsByMachine = new Map(owned.reports.map((each) => [each.machineId, each]));

      const rows = machines.map((machine): Row => {
        const reported = reportsByMachine.get(machine.id);

        return { machine, reported, state: machineSkillStatus(machine, reported, published) };
      });

      const attention = rows.filter(({ state }) => state.needsAttention);
      const shown = show === "attention" ? attention : rows;

      const rowView = (row: Row) => {
        const { machine, reported, state } = row;
        const { label, icon, tone } = statuses[state.status];
        const isOpen = opened === machine.id;
        const statusId = `skills-status-${machine.id}`;
        const detailId = `skills-detail-${machine.id}`;

        return h.li.key(machine.id).children(
          h.div
            .class(columns, "relative min-h-13 py-2", rowHighlight, isOpen && "bg-fill")
            .children(
              h.div.class("min-w-0").children(
                h.h3.children(
                  h.button
                    .attrs({
                      type: "button",
                      "aria-expanded": isOpen ? "true" : "false",
                      "aria-describedby": `${statusId} ${detailId}`,
                    })
                    .on("click", Message.Toggled({ machine: machine.id }))
                    .class(
                      "flex w-full min-w-0 items-center gap-2 text-start font-semibold after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent",
                    )
                    .children(
                      Icon(
                        h,
                        isOpen ? ChevronDown : ChevronRight,
                        isOpen ? "text-ink-muted" : "text-ink-muted rtl:-scale-x-100",
                      ),
                      MachineLabel(h, { key: machine.id, machine, layout: "cell" }),
                    ),
                ),
                h.p
                  .class("truncate ps-6 text-[0.8125rem] text-ink-muted md:hidden")
                  .children(state.detail),
              ),
              h.span
                .class("tabular-nums max-md:hidden", state.installed === null && "text-ink-muted")
                .children(
                  h.span.class("sr-only").children("Installed "),
                  state.installed === null ? "None" : versionName(state.installed),
                ),
              h.span
                .attr("id", statusId)
                .class(
                  "inline-flex items-center gap-1.5 text-[0.8125rem] font-medium whitespace-nowrap",
                  tone,
                )
                .children(Icon(h, icon, "size-3.5"), label),
              h.span
                .attrs({ id: detailId, title: state.detail })
                .class("truncate text-ink-muted max-md:hidden")
                .children(state.detail),
              h.span.class("text-[0.8125rem] text-ink-muted max-lg:hidden").children(
                h.span.class("sr-only").children("Checked "),
                reported
                  ? RelativeTime(h, {
                      key: `checked-${machine.id}`,
                      props: { at: reported.checkedAt },
                    })
                  : "Never",
              ),
            ),
          isOpen &&
            h.div
              .key("details")
              .class("space-y-4 border-t border-line px-4 py-4 wrap-anywhere md:ps-10")
              .children(
                h.div.class("max-w-prose space-y-4").children(
                  h.p
                    .key("facts")
                    .class("text-[0.8125rem] text-ink-muted lg:hidden")
                    .children(
                      h.span
                        .class("md:hidden")
                        .children(
                          state.installed === null
                            ? "Nothing installed · "
                            : `${versionName(state.installed)} installed · `,
                        ),
                      reported ? "Checked " : "Never checked",
                      reported &&
                        RelativeTime(h, {
                          key: `checked-detail-${machine.id}`,
                          props: { at: reported.checkedAt },
                        }),
                    ),
                  explanation(h, row, published.number, admin),
                  problemDetails(h, state, machineLabel(machine)),
                  notes(h, state, machineLabel(machine)),
                ),
              ),
        );
      };

      return h.div.class("space-y-4").children(
        FilterBar(h, {
          key: "filters",
          shown: true,
          status: {
            text: plural(shown.length, "machine"),
            hint: null,
            note: null,
            searching: false,
          },
          filters: [
            singleFilter({
              id: "status",
              options: [
                { value: Attention.literal, label: "Needs attention", count: attention.length },
              ],
              active: show,
              label: () => "Needs attention",
              shortcuts: { allCount: rows.length },
              onChange: (next) => Message.Filtered({ show: next }),
            }),
          ],
          onClear: Message.Filtered({ show: undefined }),
          search: null,
          actions: null,
        }),
        outdated,
        card(h)
          .attr("aria-label", "Machines")
          .children(
            h.div
              .class(columns, "min-h-10.5 section-heading text-[0.8125rem] font-semibold")
              .children(
                h.h2
                  .ref(heading)
                  .attr("tabindex", "-1")
                  .class("flex min-w-0 items-center gap-2 text-sm")
                  .children(
                    Icon(h, Monitor),
                    "Machines",
                    h.span
                      .class("font-normal text-ink-muted tabular-nums")
                      .children(String(shown.length)),
                  ),
                h.span.class("max-md:hidden").children("Installed"),
                h.span.class("max-md:sr-only").children("Status"),
                h.span.class("max-md:hidden").children("Details"),
                h.span.class("max-lg:hidden").children("Checked"),
              ),
            shown.length === 0
              ? h.div
                  .class("flex flex-col items-center gap-3 px-4 py-12 text-center text-ink-muted")
                  .children(
                    h.p.class("font-medium text-ink").children("No machines need attention"),
                    h.p.children("Every machine has the published set."),
                    Button(h, { onPress: Message.ShowedAll() }).children("Show all machines"),
                  )
              : h.ul.class("divide-y divide-line").children(shown.map(rowView)),
          ),
      );
    },
  })
  .pipe(Component.provide(ReadMachineSkills.layer));
