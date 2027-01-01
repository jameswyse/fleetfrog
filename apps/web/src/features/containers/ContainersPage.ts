import { DateTime, Effect, Redacted, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import {
  ArrowLeft,
  Box,
  Boxes,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleArrowUp,
  CircleCheck,
  CircleStop,
  ClipboardList,
  HardDrive,
  Layers,
  Monitor,
  Plus,
  Network,
  TriangleAlert,
  X,
} from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { EnablePermission, managed } from "#/features/settings/agents/EnablePermission.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { CopyButton } from "#/ui/CopyButton.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { PageTabs } from "#/ui/PageTabs.ts";
import { plural } from "#/ui/plural.ts";
import { Now, RelativeTime } from "#/ui/RelativeTime.ts";
import { rowHighlight } from "#/ui/rowHighlight.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { watchHeight } from "#/ui/watchShown.ts";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { cleanupMachineName } from "@fleetfrog/protocol/domain/containerCleanup";
import { ResourceKind, resources, type Resource } from "@fleetfrog/protocol/domain/containers";
import { ServiceSelection, serviceProblem } from "@fleetfrog/protocol/domain/serviceUpdate";

import { FilterBar } from "../overview/filters/FilterBar.ts";
import { switchFilter } from "../overview/filters/pageFilters.ts";
import { toolClass } from "../overview/overviewMenus.ts";
import { toolbarSearch } from "../overview/overviewSearch.ts";
import { SummaryButton, summaryPreference } from "../overview/SummaryButton.ts";
import { fileSize } from "../repositories/folderSize.ts";
import { ContainerCleanup } from "./ContainerCleanup.ts";
import { ContainerControls, Control, Request, controlResult } from "./ContainerControls.ts";
import { ContainerLogs } from "./ContainerLogs.ts";
import { ImageUpdates } from "./ImageUpdates.ts";
import {
  Inventories,
  groupedResources,
  labels,
  machineInventory,
  inventoryView,
  problem,
  related,
  statuses,
  type Host,
} from "./inventory.ts";
import { ChangeService, ReviewService } from "./ServiceUpdate.ts";

const actionResult = { subject: Schema.String, ...controlResult };

const containerSummary = summaryPreference("containers");
const ContainerFilter = Schema.NullOr(Schema.Literals(["problems", "updates"]));

const Message = UiSchema.TaggedEnum({
  Searched: { q: Schema.String },
  Filtered: { only: ContainerFilter },
  More: {},
  ToggledSummary: {},
  ToolbarMeasured: { height: Schema.Finite },
  ChangingService: { selection: ServiceSelection, subject: Schema.String },
  Submitted: { request: Request, subject: Schema.String },
  ServiceFinished: actionResult,
  Finished: actionResult,
  Dismissed: {},
});
type H = Html.H<typeof Message.Type>;
const resultRef = Html.ref("Container action result", "div");
const icons = { containers: Box, images: Layers, volumes: HardDrive, networks: Network };
const link = "inline-flex min-h-8 items-center gap-1.5 text-accent-text hover:underline";

const row = "flex min-h-9 w-full items-center gap-2 px-3 py-1.5 hover:bg-fill";
const badge = "rounded-full bg-surface px-2 text-xs tabular-nums";
const href = AppRoute.Containers.href;

const capitalise = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

function state(h: H, host: Host, item: Resource) {
  const value =
    item.status === "exited" && item.container?.exitCode === 0 ? "stopped" : item.status;

  if (host.status !== "Ready") {
    return h.span.class("text-[0.8125rem] text-ink-muted").children("Was ", value);
  }

  const running = value === "running";

  return h.span
    .class(
      "inline-flex shrink-0 items-center gap-1.5 text-[0.8125rem] font-medium",
      problem(value) ? "text-danger" : running ? "text-clean" : "text-ink-muted",
    )
    .children(
      Icon(h, problem(value) ? CircleAlert : running ? CircleCheck : CircleStop, "size-3.5"),
      capitalise(value),
    );
}

const focusSelection = Mount.make(
  "ContainerSelection",
  { args: { item: Schema.NullOr(Schema.String) } },
  (page: HTMLElement, _args, changes) =>
    Effect.suspend(() => {
      let origin: HTMLElement | null = null;

      return changes.pipe(
        Stream.changes,
        Stream.runForEach(({ item }) =>
          Effect.sync(() => {
            const target = item ? page.querySelector<HTMLElement>("aside a") : origin;
            origin = item ? page.querySelector<HTMLElement>("details a[aria-current]") : null;

            if (target) {
              requestAnimationFrame(() => {
                if (target.isConnected) {
                  target.focus({ preventScroll: true });
                  target.scrollIntoView({ block: "nearest" });
                }
              });
            }
          }),
        ),
        Effect.as(Component.noop),
      );
    }),
);

function allowDocker(h: H, key: string, place?: string | View.Content<typeof Message.Type>) {
  const command = "fleetfrog agent allow containers";

  return h.div.class("space-y-2 py-1").children(
    place &&
      h.h2
        .class("font-semibold wrap-anywhere")
        .children("Allow FleetFrog to see Docker on ", place),
    h.div.class("flex flex-wrap items-center gap-3").children(
      h.code.class("select-all break-words").children(command),
      CopyButton(h, {
        key,
        props: {
          text: Redacted.make(command),
          label: "Copy command",
          tone: "secondary",
          whenCopied: "Copied the command",
          whenRefused: "Select the command and copy it.",
        },
      }),
    ),
  );
}

function machineCell(h: H, host: Host, key: string) {
  return MachineLabel(h, { key, machine: host.machine, layout: "cell" });
}

function hostNote(h: H, host: Host, view: "list" | "detail", admin: boolean) {
  const label = statuses[host.status];
  const name = MachineLabel(h, { key: "note-" + view, machine: host.machine });

  return h.div.class("space-y-1 rounded-lg border border-line bg-surface px-4 py-3").children(
    !(host.status === "Disabled" && host.policyReadable) &&
      h.h2.class("font-semibold wrap-anywhere").children(name, " · ", label),
    host.status === "Disabled" &&
      (host.policyReadable
        ? admin && managed(host.machine)
          ? EnablePermission(h, {
              key: "inventory-" + view,
              props: { machine: host.machine, tier: "containers" },
            })
          : allowDocker(h, "allow-" + view, name)
        : h.p.children("The agent can't read its policy file.")),
    host.status === "Denied" &&
      h.p.children("Check that the agent can read the local Docker socket."),
    host.status === "Remote" && h.p.children("Choose a local Docker context."),
    host.status === "Update" &&
      h.a
        .class(link)
        .attr("href", AppRoute.Machine.href({ params: { machineId: host.id } }))
        .children("Open machine", Icon(h, ChevronRight)),
    host.at &&
      host.inventory &&
      h.p
        .class("text-ink-muted")
        .children("Last seen ", RelativeTime(h, { key: "seen-" + view, props: { at: host.at } })),
  );
}

function controls(h: H, host: Host, c: NonNullable<Resource["container"]>) {
  if (c.replacement) {
    return h.p.class("text-ink-muted").children(
      {
        previous: "Update failed. Check the shared data before restoring this version.",
        failed: "Update failed. Open the previous container to review recovery.",
        updating: "Service update in progress.",
        blocked: "Check the service update on the machine.",
      }[c.replacement],
    );
  }

  if (host.protectedIds.has(c.id)) {
    return h.p
      .class("text-ink-muted")
      .children("FleetFrog needs this container. Manage it on the machine.");
  }

  if (host.controls) {
    return ContainerControls(h, {
      key: JSON.stringify([host.id, c.id]),
      props: {
        machine: host.id,
        machineName: host.name,
        project: null,
        members: [c],
        pending: h.isRunning(Control, { machine: host.id, container: c.id }),
      },
      onEmit: {
        Submitted: ({ request }) =>
          Message.Submitted({ request, subject: c.name + " on " + host.name }),
      },
    });
  }

  if (host.supportsControl && managed(host.machine)) {
    return EnablePermission(h, {
      key: "control-" + host.id,
      props: { machine: host.machine, tier: "container-control" },
    });
  }

  return host.supportsControl
    ? h.p
        .class("text-ink-muted wrap-anywhere")
        .children(
          "To control containers, read logs and check for image updates on ",
          host.name,
          ", run ",
          h.code.class("select-all").children("fleetfrog agent allow container-control"),
          ".",
        )
    : h.p
        .class("text-ink-muted")
        .children("Update the agent to control containers, read logs and check images.");
}

function detail(
  h: H,
  host: Host,
  kind: ResourceKind,
  item: Resource,
  admin: boolean,
  logsHref: string,
) {
  const c = item.container;
  const created = c?.created ?? item.created;

  const fields = [
    ["Machine", MachineLabel(h, { key: "detail", machine: host.machine })],
    ["Compose project", c?.project],
    ["Service", c?.service],
    ["Image", c?.image],
    ["Published ports", c?.ports.join(", ")],
    ["Health", c?.health ? capitalise(c.health) : undefined],
    ["Exit code", c?.exitCode === undefined ? undefined : String(c.exitCode)],
    ["Driver", item.driver],
    ["Size", item.size === undefined ? undefined : fileSize(item.size)],
    [
      "Created",
      created !== undefined && created > 0 && created <= 8640000000000
        ? dateAndTime.format(created * 1000)
        : undefined,
    ],
    ["ID", item.id],
  ];

  const updating =
    c &&
    admin &&
    host.controls &&
    host.updatesServices &&
    !host.protectedIds.has(c.id) &&
    (c.replacement === "previous" ||
      (!c.replacement && c.update?.status === "available" && !c.update.managedBy));

  const reason = c && updating ? serviceProblem(c, host.inventory?.containers ?? []) : null;
  const links = related(host, kind, item);

  return h.div.class("space-y-4 p-4").children(
    h.h2
      .class("flex items-start gap-2 text-lg font-semibold wrap-anywhere")
      .children(Icon(h, icons[kind], "mt-1 size-5"), item.name),
    host.status !== "Ready" && hostNote(h, host, "detail", admin),
    state(h, host, item),
    c && admin && host.status === "Ready" && controls(h, host, c),
    c &&
      admin &&
      host.readsLogs &&
      h.div
        .class("flex items-center gap-5 border-b border-line")
        .children(
          h.span
            .class("border-b-2 border-accent py-2 font-semibold text-accent-text")
            .attr("aria-current", "page")
            .children("Details"),
          h.a.class("py-2 hover:underline").attr("href", logsHref).children("Logs"),
        ),
    c &&
      admin &&
      !c.replacement &&
      host.checksUpdates &&
      ImageUpdates(h, {
        key: host.id,
        props: {
          machine: host.id,
          name: host.name,
          update: c.update ?? null,
          checking: host.inventory?.checkingUpdates === true,
        },
      }),
    c &&
      updating &&
      (reason
        ? h.p.class("text-ink-muted").children(reason)
        : ReviewService(h, {
            key: JSON.stringify([host.id, c.id, c.replacement]),
            props: {
              machine: host.id,
              id: c.id,
              restore: c.replacement === "previous",
              pending: h.isRunning(ChangeService, { machine: host.id }),
            },
            onEmit: {
              Submitted: ({ selection }) =>
                Message.ChangingService({
                  selection,
                  subject: selection.request.review.name + " on " + host.name,
                }),
            },
          })),
    h.dl
      .class("rounded-xl border border-line px-3")
      .children(
        fields.map(
          ([name, value]) =>
            value &&
            h.div
              .class("flex justify-between gap-3 py-3")
              .children(
                h.dt.class("shrink-0 text-ink-muted").children(name),
                h.dd.class("text-end wrap-anywhere").children(value),
              ),
        ),
      ),
    links.length > 0 &&
      h.section.class("overflow-hidden rounded-xl border border-line").children(
        h.h3
          .class("section-heading flex min-h-10 items-center gap-2 px-3 font-semibold")
          .children(Icon(h, Boxes), c ? "Connections" : "Containers"),
        links.map(({ kind: k, row: r }) =>
          h.a
            .attr("href", href({ search: { machine: host.id, kind: k, on: host.id, item: r.id } }))
            .class(row + " text-accent-text wrap-anywhere")
            .children(Icon(h, icons[k]), r.name, Icon(h, ChevronRight, "ms-auto")),
        ),
      ),
  );
}

function addMachines(h: H, all: Host[], admin: boolean) {
  const disabled = all.filter((host) => host.status === "Disabled" && host.policyReadable);

  return h.div.class("max-h-[45dvh] overflow-y-auto").children(
    disabled.flatMap((host) =>
      admin && managed(host.machine)
        ? [
            EnablePermission(h, {
              key: "enable-" + host.id,
              props: { machine: host.machine, tier: "containers", row: true },
            }),
          ]
        : [],
    ),
    (!disabled.length || disabled.some((host) => !admin || !managed(host.machine))) &&
      allowDocker(h, "add-machine"),
    h.a
      .attr("href", AppRoute.AgentSettings.href({ search: {} }))
      .class(link)
      .children("Manage agent permissions"),
  );
}

function summary(h: H, hosts: Host[], kind: ResourceKind, admin: boolean, all: Host[]) {
  const ready = hosts.filter((host) => host.status === "Ready");

  const issues = ready.flatMap(
    (host) =>
      host.inventory?.containers
        .filter((c) => problem(c.health ?? "") || problem(c.state))
        .map((c) => ({ host, c })) ?? [],
  );

  return h.div.class("space-y-3 p-4").children(
    h.section.class("overflow-hidden rounded-xl border border-line").children(
      h.h3
        .class("section-heading flex min-h-10 items-center gap-2 px-3 font-semibold")
        .children(
          Icon(h, Monitor),
          "Machines",
          h.span.class(badge + " ms-auto").children(`${ready.length} reporting`),
        ),
      h.div.class("max-h-[45dvh] overflow-y-auto py-1").children(
        hosts.map((host) =>
          h.div
            .key(host.id)
            .class("flex items-center pe-3")
            .children(
              h.a
                .class(row + " min-w-0 flex-1")
                .attr("href", href({ search: { machine: host.id, kind } }))
                .children(
                  h.span.class(
                    "size-2 shrink-0 rounded-full",
                    host.online ? "bg-clean" : "bg-ink-muted",
                  ),
                  h.span
                    .class("min-w-0 font-medium")
                    .children(machineCell(h, host, "summary-" + host.id)),
                  h.span
                    .class("ms-auto shrink-0 text-xs text-ink-muted")
                    .children(
                      host.status === "Ready"
                        ? `${host.inventory?.containers.length ?? 0} containers`
                        : statuses[host.status],
                    ),
                ),
            ),
        ),
      ),
      h.details
        .class("group border-t border-line")
        .children(
          h.summary
            .class(row + " min-h-11 cursor-pointer list-none text-accent-text")
            .children(
              Icon(h, Plus, "group-open:hidden"),
              Icon(h, ChevronDown, "hidden group-open:block"),
              "Add a machine",
            ),
          h.div.class("px-3 pb-3").children(addMachines(h, all, admin)),
        ),
    ),
    issues.length > 0 &&
      h.section.class("overflow-hidden rounded-xl border border-line").children(
        h.h3
          .class("flex min-h-10 items-center gap-2 bg-danger-soft px-3 font-semibold")
          .children(
            Icon(h, TriangleAlert, "text-danger"),
            "Problems",
            h.span.class(badge + " ms-auto").children(String(issues.length)),
          ),
        issues.slice(0, 10).map(({ host, c }) =>
          h.a
            .class(row)
            .attr("href", href({ search: { on: host.id, item: c.id } }))
            .children(
              h.span
                .class("min-w-0 truncate")
                .children(
                  c.name,
                  h.span
                    .class("block text-xs text-danger")
                    .children(c.health === "unhealthy" ? "Unhealthy" : "Restarting"),
                ),
              h.span
                .class("ms-auto min-w-0 text-xs text-ink-muted")
                .children(machineCell(h, host, JSON.stringify(["problem", host.id, c.id]))),
            ),
        ),
      ),
    h.section.class("overflow-hidden rounded-xl border border-line").children(
      h.h3
        .class("section-heading flex min-h-10 items-center gap-2 px-3 font-semibold")
        .children(Icon(h, Boxes), "Docker"),
      ResourceKind.literals.map((k) =>
        h.a
          .attr("href", href({ search: { kind: k } }))
          .class(row)
          .children(
            Icon(h, icons[k]),
            labels[k],
            h.span
              .class("ms-auto tabular-nums")
              .children(
                String(ready.reduce((n, host) => n + (host.inventory?.[k].length ?? 0), 0)),
              ),
            Icon(h, ChevronRight),
          ),
      ),
    ),
  );
}

export const ContainersPage = Html.component({
  name: "ContainersPage",
  props: Schema.Struct({ route: AppRoute.subset(["Containers"]), admin: Schema.Boolean }),
  model: Schema.Struct({
    toolbarHeight: Schema.Finite,
    summaryOpen: Schema.Boolean,
    q: Schema.String,
    only: ContainerFilter,
    limit: Schema.Int,
    result: Schema.NullOr(Schema.Struct(actionResult)),
  }),
  message: Message,
  queries: {
    fleet: fleetQuery,
    inventories: { query: Inventories, args: () => ({}) },
    now: { query: Now, args: () => ({}) },
  },
})
  .make({
    init: () => ({
      toolbarHeight: 0,
      summaryOpen: containerSummary.load() ?? true,
      q: "",
      only: null,
      limit: 100,
      result: null,
    }),
    update: {
      Searched: ($, { q }) => $.evolve({ q, limit: 100 }),
      Filtered: ($, { only }) => $.evolve({ only, limit: 100 }),
      ToolbarMeasured: ($, { height }) => $.evolve({ toolbarHeight: height }),
      ToggledSummary: ($) => {
        const open = !$.model.summaryOpen;

        return $.evolve({ summaryOpen: open }).run(containerSummary.save(open));
      },
      More: ($) => $.evolve({ limit: $.model.limit + 100 }),
      ChangingService: ($, { selection, subject }) =>
        $.evolve({ result: null }).run(
          Command.map(ChangeService.make(selection), (result) =>
            Message.ServiceFinished({
              subject,
              status: result.changed.length
                ? selection.request.action === "restore"
                  ? "Restored the previous version."
                  : "Updated the service."
                : "",
              problem: result.problem,
            }),
          ),
        ),
      Submitted: ($, { request, subject }) =>
        $.run(
          Command.map(Control.make(request), (result) => Message.Finished({ subject, ...result })),
        ),
      ServiceFinished: ($, { subject, status, problem: failure }) =>
        $.evolve({ result: { subject, status, problem: failure } }).run(
          HtmlCommand.focus(resultRef, () => Component.noop),
        ),
      Finished: ($, { subject, status, problem: failure }) =>
        $.evolve({ result: { subject, status, problem: failure } }),
      Dismissed: ($) => $.evolve({ result: null }),
    },
    view: (h, { toolbarHeight, summaryOpen, q, only, limit, result: outcome }) => {
      const fleet = currentFleet(h.queries.fleet);

      if (!fleet || !AsyncResult.isSuccess(h.queries.inventories)) {
        return waitingForHub(h, h.queries.fleet, "page", "Hub");
      }

      const result = h.queries.inventories.value;

      if (result._tag === "Failed") {
        return h.p.class("px-6 py-4 text-sm").children(result.message);
      }

      const snapshots = result.value;
      const now = DateTime.makeUnsafe(AsyncResult.getOrElse(h.queries.now, () => Date.now()));
      const { machine, kind = "containers", on, item, summary: showSummary } = h.props.route.search;

      const all = fleet.machines
        .filter((m) => supports(m, "containers"))
        .map((m) => machineInventory(m, snapshots.get(m.id), now));

      const { hosts, shown, empty } = inventoryView(all, machine);

      const notice =
        h.props.admin &&
        outcome &&
        h.div
          .ref(resultRef)
          .attr("tabindex", "-1")
          .class(
            "flex scroll-mt-20 items-start gap-3 rounded-lg border border-line bg-surface px-3 py-2 outline-none",
          )
          .children(
            h.div
              .attr("role", "status")
              .class("min-w-0 flex-1 wrap-anywhere")
              .children(
                h.p.class("font-semibold").children(outcome.subject),
                outcome.status && h.p.children(outcome.status),
                outcome.problem && h.p.class("text-danger").children(outcome.problem),
              ),
            h.button
              .class(toolClass(false))
              .attrs({ type: "button", "aria-label": "Dismiss result", title: "Dismiss result" })
              .on("click", Message.Dismissed())
              .children(Icon(h, X)),
          );

      if (empty) {
        return h.div
          .class("space-y-3 px-3 py-3 text-sm sm:px-6")
          .children(
            h.h1.class("sr-only").children("Containers"),
            notice,
            h.div
              .class("rounded-lg border border-line bg-surface px-4 py-3")
              .children(
                all.length === 0 && fleet.machines.length > 0
                  ? h.p.children("The agents on your machines don't report containers.")
                  : addMachines(h, all, h.props.admin),
                all.some((host) => host.status === "Update") &&
                  h.p.class("text-ink-muted").children("Update older agents first."),
              ),
          );
      }

      const logs = kind === "containers" && h.props.admin ? h.props.route.search.logs : undefined;
      const selected = (logs && !machine ? hosts : shown).find((host) => host.id === on);

      const current = selected?.inventory
        ? resources(selected.inventory, kind).find((r) => r.id === item)
        : undefined;

      const groups = groupedResources(shown, kind, q, {
        updatesOnly: kind === "containers" && only === "updates",
        problemsOnly: kind === "containers" && only === "problems",
      });

      const base = machine ? { machine } : {};
      const total = groups.reduce((n, g) => n + g.items.length, 0);
      const panel = Boolean(showSummary) || Boolean(item);

      const filtering = (kind === "containers" && only !== null) || Boolean(q.trim());

      const focus = shown[0];

      const note =
        machine && focus && focus.status !== "Ready"
          ? hostNote(h, focus, "list", h.props.admin)
          : null;

      const full = logs === "full";
      const toolbarShown = !full && (!panel || toolbarHeight > 0);

      const logsHref = (mode: "panel" | "full", id = item) =>
        href({ search: { ...base, kind, ...(on && { on }), ...(id && { item: id }), logs: mode } });

      const viewing = logs && item && selected?.allowed && (!selected.online || selected.readsLogs);

      const sidePanel = () =>
        item
          ? current && selected
            ? detail(h, selected, kind, current, h.props.admin, logsHref("panel"))
            : h.p.class("p-4").children("No longer listed.")
          : summary(h, hosts, kind, h.props.admin, all);

      let remaining = limit;

      const filter = (id: "problems" | "updates") =>
        switchFilter({
          id,
          on: only === id,
          count: null,
          onChange: (enabled) => Message.Filtered({ only: enabled ? id : null }),
        });

      return h.div
        .class(
          "flex min-h-0 flex-1 flex-col text-sm",
          !full && "lg:grid lg:grid-rows-[auto_1fr]",
          !full &&
            (item || summaryOpen
              ? "lg:grid-cols-[minmax(0,2fr)_minmax(21rem,1fr)]"
              : "lg:grid-cols-[minmax(0,1fr)]"),
        )
        .style({
          "--panel-top": `calc(var(--app-header-height) + ${full ? 0 : toolbarHeight}px)`,
        })
        .onMount(focusSelection({ item: item ?? null }))
        .children(
          h.div
            .class(
              "col-span-full min-w-0 space-y-3 bg-canvas px-4 pt-1 pb-3 sm:px-6 lg:sticky lg:top-(--app-header-height) lg:z-10",
              full ? "hidden" : panel && "max-lg:hidden",
            )
            .onMount(
              watchHeight({}).pipe(Mount.map((height) => Message.ToolbarMeasured({ height }))),
            )
            .children(
              h.h1.class("sr-only").children("Containers"),
              h.div.class("pb-px text-base").children(
                PageTabs(h, {
                  label: "Docker resources",
                  tabs: ResourceKind.literals.map((k) => ({
                    label: labels[k],
                    href: href({ search: { ...base, kind: k } }),
                    current: k === kind,
                  })),
                }),
              ),
              FilterBar(h, {
                key: "filters",
                shown: toolbarShown,
                status: {
                  text: plural(total, kind.slice(0, -1)),
                  hint: null,
                  note: null,
                  searching: false,
                },
                search: toolbarSearch(h, {
                  shown: toolbarShown,
                  label: "Search " + kind,
                  value: q,
                  onSearch: (value) => Message.Searched({ q: value }),
                  onClear: Message.Searched({ q: "" }),
                }),
                filters: [
                  kind === "containers" &&
                    (only === "updates" || shown.some((host) => host.checksUpdates)) &&
                    filter("updates"),
                  kind === "containers" && filter("problems"),
                ],
                onClear: Message.Filtered({ only: null }),
                actions: [
                  h.props.admin &&
                    ContainerCleanup(h, {
                      key: machine ?? "all",
                      props: {
                        machines: fleet.machines,
                        sources: shown.map((host) => ({
                          machine: host.id,
                          name: cleanupMachineName(host.machine, fleet.machines),
                          inventory: host.cleans ? (host.inventory ?? null) : null,
                          unavailable:
                            host.status !== "Ready"
                              ? statuses[host.status]
                              : host.machine.connection._tag === "Online" &&
                                  !host.machine.connection.capabilities.cleansContainers
                                ? "Update agent"
                                : null,
                        })),
                      },
                    }),
                  !item &&
                    SummaryButton(h, { open: summaryOpen, toggle: Message.ToggledSummary() }),
                  h.a
                    .class(toolClass(false) + " lg:hidden")
                    .attrs({
                      href: href({ search: { ...base, kind, summary: true } }),
                      "aria-label": "Summary",
                      title: "Summary",
                    })
                    .children(
                      Icon(h, ClipboardList),
                      h.span.class("max-md:sr-only").children("Summary"),
                    ),
                ],
              }),
            ),
          h.div
            .class(
              "min-h-0 min-w-0 flex-1 space-y-3 px-4 pb-3 sm:px-6 lg:[&_:is(a,button,summary)]:scroll-mt-(--panel-top)",
              full ? "hidden" : panel && "max-lg:hidden",
            )
            .children(
              machine &&
                h.a
                  .attr("href", href({ search: { kind } }))
                  .class(
                    "inline-flex min-h-8 max-w-full items-center gap-2 rounded-md bg-accent-soft px-2 text-accent-text",
                  )
                  .children(
                    h.span.class("sr-only").children("Clear machine filter for "),
                    focus ? machineCell(h, focus, "filter") : "All machines",
                    Icon(h, X),
                  ),
              note,
              h.div.class("contents").children(!panel && notice),
              total > 0 &&
                h.div.class("overflow-hidden rounded-lg border border-line bg-surface").children(
                  h.div
                    .class(
                      "flex min-h-11 items-center gap-4 px-4 text-[0.8125rem] font-semibold max-md:hidden",
                    )
                    .children(
                      h.span.class("flex-1").children(kind === "containers" ? "Container" : "Name"),
                      h.span
                        .class("w-2/5")
                        .children(
                          kind === "containers" ? "Image" : kind === "images" ? "Size" : "Driver",
                        ),
                      kind === "containers" &&
                        h.span.class("hidden w-20 xl:block").children("Host port"),
                      h.span
                        .class("w-32 pe-5 text-end")
                        .children(kind === "containers" ? "Status" : "Containers"),
                    ),
                  groups.map((group) => {
                    if (remaining <= 0) {
                      return null;
                    }

                    const { host, project, items } = group;
                    const page = items.slice(0, remaining);
                    const groupKey = JSON.stringify([host.id, project]);
                    remaining -= page.length;

                    const [first, ...others] = host.projects.get(project) ?? [];

                    const actions =
                      h.props.admin &&
                      host.controls &&
                      project &&
                      first &&
                      ![first, ...others].some((c) => c.replacement) &&
                      !host.protectedIds.has(first.id)
                        ? ContainerControls(h, {
                            key: "control-" + groupKey,
                            props: {
                              machine: host.id,
                              machineName: host.name,
                              project,
                              members: [first, ...others],
                              pending: h.isRunning(Control, {
                                machine: host.id,
                                composeProject: project,
                              }),
                            },
                            onEmit: {
                              Submitted: ({ request }) =>
                                Message.Submitted({
                                  request,
                                  subject: project + " on " + host.name,
                                }),
                            },
                          })
                        : null;

                    return h.div
                      .key(groupKey)
                      .class("relative")
                      .children(
                        h.details
                          .attr("open", "")
                          .class("group border-t border-line")
                          .children(
                            h.summary
                              .class(
                                "section-heading flex min-h-11 border-line group-open:border-b cursor-pointer list-none items-center gap-1.5 px-3 py-2 font-semibold md:gap-2",
                                kind === "images" && "md:px-4",
                                actions && "pe-11",
                              )
                              .children(
                                Icon(h, ChevronDown, "group-[:not([open])]:-rotate-90"),
                                kind === "containers"
                                  ? [
                                      Icon(h, Layers, "max-md:hidden"),
                                      h.span.class("truncate").children(project ?? "Standalone"),
                                    ]
                                  : machineCell(h, host, groupKey),
                                h.span.class(badge).children(String(items.length)),
                                group.size &&
                                  h.span
                                    .class(
                                      "shrink-0 text-xs font-medium tabular-nums text-ink-muted",
                                      kind === "images" && "md:ms-auto md:me-36 md:w-2/5",
                                    )
                                    .children(group.size),
                                group.updates > 0 &&
                                  h.span
                                    .class(
                                      "inline-flex shrink-0 items-center gap-1 text-xs text-accent-text",
                                    )
                                    .children(
                                      Icon(h, CircleArrowUp, "size-3.5"),
                                      String(group.updates),
                                      h.span
                                        .class("sr-only")
                                        .children(group.updates === 1 ? " update" : " updates"),
                                    ),
                                group.problems > 0 &&
                                  h.span
                                    .class("flex items-center gap-1 text-xs text-danger")
                                    .children(Icon(h, TriangleAlert), String(group.problems)),
                                !machine &&
                                  kind === "containers" &&
                                  h.span
                                    .class("ms-auto min-w-0 text-xs font-medium")
                                    .children(machineCell(h, host, groupKey)),
                              ),
                            page.map((r) => {
                              const info = r.container?.image ?? r.driver ?? fileSize(r.size ?? 0);

                              return h.a
                                .key(r.id)
                                .attrs({
                                  "aria-current":
                                    on === host.id && item === r.id ? "true" : undefined,
                                })
                                .attr(
                                  "href",
                                  href({ search: { ...base, kind, on: host.id, item: r.id } }),
                                )
                                .class(
                                  "flex min-h-13 scroll-mt-20 items-center gap-2 px-3 py-2 focus-visible:-outline-offset-2 md:gap-4 md:px-4",
                                  on === host.id && item === r.id ? "bg-accent-soft" : rowHighlight,
                                )
                                .children(
                                  h.span.class("flex min-w-0 flex-1 items-center gap-2").children(
                                    r.container?.update?.status === "available"
                                      ? h.span
                                          .class("text-accent-text")
                                          .attr("title", "Update available")
                                          .children(Icon(h, CircleArrowUp))
                                      : Icon(h, icons[kind], "text-ink-muted"),
                                    h.span.class("min-w-0").children(
                                      h.span
                                        .class("block truncate font-medium")
                                        .children(
                                          r.name,
                                          r.container?.update?.status === "available" &&
                                            h.span.class("sr-only").children(" Update available"),
                                        ),
                                      r.container?.replacement &&
                                        h.span
                                          .class("block text-xs font-medium text-ink-muted")
                                          .children(
                                            {
                                              previous: "Update failed · Previous version",
                                              failed: "Update failed · New version",
                                              updating: "Updating service",
                                              blocked: "Check service on machine",
                                            }[r.container.replacement],
                                          ),
                                      h.span
                                        .class("block truncate text-xs text-ink-muted md:hidden")
                                        .children(info),
                                    ),
                                  ),
                                  h.span
                                    .class(
                                      "w-2/5 truncate font-mono text-[0.8125rem] text-ink-muted max-md:hidden",
                                    )
                                    .children(info),
                                  r.container &&
                                    h.span
                                      .class(
                                        "hidden w-20 truncate font-mono text-[0.8125rem] text-ink-muted xl:block",
                                      )
                                      .children(
                                        r.container.ports
                                          .map((port) => port.split(" ")[0])
                                          .join(", ") || "-",
                                      ),
                                  h.span
                                    .class("flex shrink-0 items-center justify-end gap-2 md:w-32")
                                    .children(
                                      r.container
                                        ? state(h, host, r)
                                        : String(r.containers.length || capitalise(r.status)),
                                      Icon(h, ChevronRight, "size-3.5 text-ink-muted"),
                                    ),
                                );
                            }),
                          ),
                        actions,
                      );
                  }),
                ),
              total > limit &&
                h.button.class(toolClass(false)).on("click", Message.More()).children("Show more"),
              total === 0 &&
                !note &&
                (!filtering && !machine && !shown.length
                  ? h.div.class("py-4 text-ink-muted").children(
                      "No " + kind + " reported yet. ",
                      h.a
                        .class(link + " lg:hidden")
                        .attr("href", href({ search: { ...base, kind, summary: true } }))
                        .children("See machine status", Icon(h, ChevronRight)),
                    )
                  : h.p
                      .class("py-4 text-ink-muted")
                      .children(
                        filtering ? "No matching " + kind + "." : "No " + kind + " found.",
                      )),
            ),
          h.aside
            .class(
              "min-w-0 max-lg:min-h-[calc(100dvh-var(--app-header-height))] border-line bg-surface lg:sticky lg:top-(--panel-top) lg:h-[calc(100dvh-var(--panel-top))] lg:overflow-auto lg:border-s",
              !panel && "max-lg:hidden",
              !item && !summaryOpen && "lg:hidden",
              viewing && "flex flex-col max-lg:h-[calc(100dvh-var(--app-header-height))]",
              full && "lg:!border-s-0",
            )
            .children(
              h.div
                .class("flex min-h-12 items-center justify-between border-b border-line px-4")
                .children(
                  item
                    ? h.a
                        .class(link + " scroll-mt-20")
                        .attr("href", href({ search: { ...base, kind } }))
                        .children(Icon(h, ArrowLeft), labels[kind])
                    : h.h2.class("text-base font-semibold").children("Summary"),
                  showSummary &&
                    h.a
                      .class(toolClass(false) + " lg:hidden")
                      .attrs({
                        "aria-label": "Close summary",
                        title: "Close summary",
                        href: href({ search: { ...base, kind } }),
                      })
                      .children(Icon(h, X)),
                ),
              h.div.class("contents").children(panel && notice),
              viewing && item
                ? h.div.class("flex min-h-0 flex-1 flex-col gap-2 p-4 pb-1").children(
                    h.h2
                      .class("flex items-center gap-2 text-lg font-semibold wrap-anywhere")
                      .children(Icon(h, Box), current?.name ?? "Container logs"),
                    h.div
                      .class("flex flex-wrap items-center gap-2 text-ink-muted")
                      .children(selected.name, current && state(h, selected, current)),
                    !full &&
                      current?.container &&
                      selected.status === "Ready" &&
                      h.div
                        .class("[@media(max-height:620px)]:hidden")
                        .children(controls(h, selected, current.container)),
                    ContainerLogs(h, {
                      key: JSON.stringify([selected.id, item]),
                      props: {
                        machine: selected.id,
                        container: item,
                        name: current?.name ?? "",
                        available: Boolean(current),
                        online: selected.online,
                        full,
                        details: href({ search: { ...base, kind, on: selected.id, item } }),
                        expand: logsHref(full ? "panel" : "full"),
                        replacements: current
                          ? []
                          : (selected.inventory?.containers ?? []).map((c) => ({
                              name: c.name,
                              href: logsHref(logs, c.id),
                            })),
                      },
                    }),
                  )
                : sidePanel(),
            ),
        );
    },
  })
  .pipe(Component.provide([Inventories.layer, Now.layer, Control.layer, ChangeService.layer]));
