import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronDown } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Icon } from "#/ui/Icon.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { PageTabs } from "#/ui/PageTabs.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { sectionBody, titleHeading } from "#/ui/sectionBand.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";

import { ReadSessionVersions } from "./readSessionVersions.ts";
import { statusDot } from "./statusDot.ts";
import { comparedToolNames, compareVersions } from "./versionGroups.ts";

import type { ComparedTool, VersionGroup } from "./versionGroups.ts";

const mostUnfolded = 20;

const Message = UiSchema.TaggedEnum({ ToggledGroup: { id: Schema.String } });
type Message = typeof Message.Type;

function machineRow(
  h: Html.H<Message>,
  { machine, name, seenAt }: VersionGroup["machines"][number],
) {
  const online = machine.connection._tag === "Online";

  return h.li.key(machine.id).children(
    h.a
      .attr("href", AppRoute.Machine.href({ params: { machineId: machine.id } }))
      .class(
        "flex min-h-11 items-center gap-2.5 px-4 py-2 hover:bg-surface-raised focus-visible:-outline-offset-2 max-xs:flex-wrap",
      )
      .children(
        statusDot(h, { running: online, className: "size-2.5" }),
        h.span.class("min-w-0 truncate font-medium").children(name),
        !online && h.span.class("shrink-0 text-ink-muted").children("Offline"),
        seenAt !== null &&
          h.span
            .class("ms-auto shrink-0 text-ink-muted tabular-nums")
            .children(RelativeTime(h, { key: machine.id, props: { at: seenAt } })),
      ),
  );
}

function versionGroup(
  h: Html.H<Message>,
  tool: ComparedTool,
  { version, machines }: VersionGroup,
  index: number,
  open: (id: string) => boolean,
) {
  const id = `${tool}/${version ?? ""}`;
  const listId = `machines-on-version-${index}`;
  const shown = open(id);

  return h.section.key(id).children(
    h.h3.children(
      h.button
        .attrs({
          type: "button",
          "aria-expanded": shown ? "true" : "false",
          "aria-controls": shown ? listId : undefined,
        })
        .on("click", Message.ToggledGroup({ id }))
        .class(`${titleHeading} w-full text-start ` + (shown ? "" : "rounded-b-xl border-b pb-0.5"))
        .children(
          h.span
            .class("min-w-0 text-base font-semibold wrap-anywhere tabular-nums")
            .children(version ?? "No version seen"),
          h.span
            .class("shrink-0 text-ink-muted tabular-nums")
            .children(plural(machines.length, "machine")),
          Icon(h, ChevronDown, "ms-auto size-4.5 " + (shown ? "rotate-180" : "")),
        ),
    ),
    shown &&
      h.ul
        .attr("id", listId)
        .class(`${sectionBody} divide-y divide-line`)
        .children(machines.map((machine) => machineRow(h, machine))),
  );
}

export const CompareVersions = Html.component({
  name: "CompareVersions",
  props: Schema.Struct({
    route: AppRoute.subset(["Versions"]),
    owner: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ toggled: Schema.Array(Schema.String) }),
  message: Message,
  queries: {
    fleet: fleetQuery,
    versions: {
      query: ReadSessionVersions,
      args: ({ props: { owner } }) => (owner === null ? undefined : { owner }),
    },
  },
})
  .make({
    init: () => ({ toggled: [] }),
    update: {
      ToggledGroup: ($, { id }) =>
        $.evolve({
          toggled: (toggled) =>
            toggled.includes(id) ? toggled.filter((other) => other !== id) : [...toggled, id],
        }),
    },
    view: (h, { toggled }) => {
      const { route, owner } = h.props;
      const { versions } = h.queries;
      const fleet = currentFleet(h.queries.fleet);

      if (fleet === null) {
        return waitingForHub(h, h.queries.fleet, "page");
      }

      const page = h.div.class("mx-auto w-full max-w-3xl space-y-5");

      const heading = h.h2
        .attrs({ tabindex: "-1", autofocus: "" })
        .class("text-2xl font-semibold tracking-tight")
        .children("Compare versions");

      if (owner !== null && AsyncResult.isInitial(versions)) {
        return page.children(heading, PanelLoading(h, "Loading versions…"));
      }

      const { tools, groupsOf } = compareVersions(fleet.machines, loadedValue(versions) ?? []);
      const { tool: requested } = route.search;
      const tool = requested !== undefined && tools.includes(requested) ? requested : tools[0];
      const failed = AsyncResult.isFailure(versions);

      const refusal =
        failed &&
        h.p
          .attr("role", "status")
          .class("text-ink-muted")
          .children("Couldn't load versions from sessions. FleetFrog will try again.");

      if (tool === undefined) {
        return page.children(
          heading,
          failed
            ? refusal
            : h.p
                .class("text-ink-muted")
                .children(
                  "No versions yet. They appear after someone uses Claude Code, Codex, OpenCode or ZCode on a machine that sends its sessions.",
                ),
        );
      }

      const groups = groupsOf(tool);
      const compared = groups.reduce((sum, { machines }) => sum + machines.length, 0);
      const open = (id: string) => compared <= mostUnfolded !== toggled.includes(id);

      return page.children(
        heading,
        h.div.class("border-b border-line").children(
          PageTabs(h, {
            label: "Coding agent",
            tabs: tools.map((name) => ({
              label: comparedToolNames[name],
              href: AppRoute.Versions.href({ search: { tool: name } }),
              current: name === tool,
            })),
          }),
        ),
        refusal,
        h.p
          .class("text-ink-muted")
          .children(
            tool === "t3-code"
              ? "The version installed on each machine."
              : "The version each machine last used in a session. It may have been updated since.",
          ),
        h.div
          .class("space-y-3")
          .children(groups.map((group, index) => versionGroup(h, tool, group, index, open))),
      );
    },
  })
  .pipe(Component.provide(ReadSessionVersions.layer));
