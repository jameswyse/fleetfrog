import { Effect, Redacted, Schema, type Scope } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowLeft, Check, ChevronRight, LockKeyhole, Minus, SlidersHorizontal } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { AgentUpdate } from "#/features/fleet/AgentUpdate.ts";
import { shellWord } from "#/features/settings/agents/shellWord.ts";
import { shownFolder } from "#/features/settings/agents/shownFolder.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { CopyButton } from "#/ui/CopyButton.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { rowHighlight, stickyCellOutline } from "#/ui/rowHighlight.ts";
import { SearchBox } from "#/ui/SearchBox.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { supportsAnyPermission, supportsPermission } from "@fleetfrog/protocol/domain/agentFeature";
import {
  AgentFolders,
  AgentPermission,
  allowsPermission,
  AgentSetting,
  consequences,
  foldersOpenedBy,
  libraryFolderWarnings,
  permissionNames,
  quotedPermission,
  settingProblem,
} from "@fleetfrog/protocol/domain/agentSettings";
import { agentUpdateAvailable } from "@fleetfrog/protocol/domain/agentUpdate";
import { machineLabel, type Fleet, type Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { permissionTarget } from "./EnablePermission.ts";
import { focusReview } from "./focusReview.ts";

const Target = Schema.Struct({
  machineId: MachineId,
  revision: Schema.String,
  name: Schema.String,
});
type Target = typeof Target.Type;
const Change = Schema.Struct({ targets: Schema.Array(Target), operation: AgentSetting });
const FolderList = Schema.Struct({ ...Target.fields, folders: AgentFolders });

const Model = Schema.Struct({
  search: Schema.String,
  detail: Schema.NullOr(MachineId),
  choosing: Schema.Boolean,
  bulk: Schema.NullOr(AgentPermission),
  allow: Schema.Boolean,
  selected: Schema.Array(Target),
  review: Schema.NullOr(Change),
  folders: Schema.Array(FolderList),
  showFolders: Schema.Boolean,
  path: Schema.String,
  libraryPath: Schema.String,
  notice: Schema.String,
  problem: Schema.String,
});
type Model = typeof Model.Type;

const initial = {
  search: "",
  detail: null,
  choosing: false,
  bulk: null,
  allow: true,
  selected: [],
  review: null,
  folders: [],
  showFolders: false,
  path: "",
  libraryPath: "",
  notice: "",
  problem: "",
};

const Message = UiSchema.TaggedEnum({
  Searched: { search: Schema.String },
  Opened: { detail: Schema.NullOr(MachineId) },
  ChosePermission: { bulk: Schema.NullOr(AgentPermission), allow: Schema.Boolean },
  Selected: { selected: Schema.Array(Target) },
  Reviewed: Change.fields,
  Submitted: Change.fields,
  Cancelled: {},
  Saved: { notice: Schema.String, problem: Schema.String },
  RequestedFolders: { target: Target },
  ReceivedFolders: { folders: Schema.Array(FolderList), problem: Schema.String },
  TypedPath: { path: Schema.String },
  TypedLibraryPath: { path: Schema.String },
});
type H = Html.H<typeof Message.Type>;

const capabilities = (machine: Machine) =>
  machine.connection._tag === "Online" ? machine.connection.capabilities : undefined;

function target(machine: Machine): Target {
  return {
    machineId: machine.id,
    name: machineLabel(machine),
    revision: capabilities(machine)?.settings?.revision ?? "",
  };
}

function allowed(machine: Machine) {
  const { connection } = machine;

  return connection._tag === "Offline"
    ? connection.lastPermissions
    : connection.capabilities.policyReadable
      ? connection.capabilities.allowedTiers
      : undefined;
}

function isAllowed(machine: Machine, permission: AgentPermission) {
  const tiers = allowed(machine);

  if (permission === "repositories") {
    return tiers && machine.allowsRepositories !== false;
  }

  if (permission === "t3-projects" || permission === "skills") {
    const allows = permission === "skills" ? machine.allowsSkills : machine.allowsT3Projects;

    return capabilities(machine) ? allows === true : allows;
  }

  if (permission === "library-folders") {
    return tiers && machine.libraryFolders !== undefined;
  }

  return tiers?.includes(permission);
}

const transfer = (tier: AgentPermission) => tier === "send" || tier === "receive";

const permission = (tier: AgentPermission, allow: boolean) =>
  AgentSetting.cases.Permission.make({ tier, allow });

const needsFolders = (tier: AgentPermission) => transfer(tier) || tier === "library-folders";

const opensFolders = (op: AgentSetting) =>
  op._tag === "Permission" && op.allow && needsFolders(op.tier);

function openedFolders(folders: AgentFolders | undefined, op: AgentSetting, machine?: Machine) {
  const opened = foldersOpenedBy(op, machine && capabilities(machine));

  return opened && folders?.[opened.list]?.filter((path) => path !== opened.added);
}

const same = (a: Target, b: Target) => a.machineId === b.machineId && a.revision === b.revision;
const folderList = (model: Model, t: Target) => model.folders.find((f) => same(f, t))?.folders;
const verb = (allow: boolean) => (allow ? "Turn on" : "Turn off");

class ReadFolders extends Command.Service<ReadFolders>()("web/ReadAgentFolders", {
  args: { targets: Schema.Array(Target) },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ targets }) =>
          Effect.forEach(
            targets,
            (t) =>
              hub
                .write((client) => client.ManageAgent({ ...t, operation: { _tag: "Folders" } }), {
                  task: "read agent folders",
                })
                .pipe(
                  Effect.match({
                    onFailure: (error) => ({ target: t, problem: error.message, folders: null }),
                    onSuccess: (result) => ({ ...result, target: t }),
                  }),
                ),
            { concurrency: 6 },
          ).pipe(
            Effect.map((results) =>
              Message.ReceivedFolders({
                folders: results.flatMap((r) =>
                  r.folders ? [{ ...r.target, folders: r.folders }] : [],
                ),
                problem: results
                  .flatMap((r) => (r.problem ? [r.target.name + " · " + r.problem] : []))
                  .join(" "),
              }),
            ),
          ),
    ),
  );
}

class Save extends Command.Service<Save>()("web/SaveAgentPermissions", {
  args: Change.fields,
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ targets, operation }) =>
          Effect.forEach(
            targets,
            ({ machineId, revision, name }) =>
              hub
                .write((client) => client.ManageAgent({ machineId, revision, operation }), {
                  task: "change agent permissions",
                })
                .pipe(
                  Effect.match({
                    onFailure: (error) => name + " · " + error.message,
                    onSuccess: (result) => (result.problem ? name + " · " + result.problem : null),
                  }),
                ),
            { concurrency: 6 },
          ).pipe(
            Effect.map((results) => {
              const problems = results.filter((p) => p !== null);
              const count = targets.length - problems.length;

              return Message.Saved({
                problem: problems.join(" "),
                notice: count
                  ? "Updated " +
                    (targets.length === 1
                      ? (targets[0]?.name ?? "machine")
                      : String(count) + " machines") +
                    "."
                  : "",
              });
            }),
          ),
    ),
  );
}

function state(machine: Machine, hubVersion: string) {
  const caps = capabilities(machine);

  if (!caps) {
    return "";
  }

  if (!caps.policyReadable) {
    return "Check the policy file";
  }

  if (!caps.settings) {
    return agentUpdateAvailable(machine, hubVersion) ? "Update available" : "Update required";
  }

  if (!caps.allowedTiers.includes("management")) {
    return "Not managed from here";
  }

  return agentUpdateAvailable(machine, hubVersion) ? "Update available" : "";
}

function identity(h: H, machine: Machine, hubVersion: string, key: string, summary = false) {
  const { connection } = machine;

  const names = AgentPermission.literals.flatMap((t) =>
    isAllowed(machine, t) ? [permissionNames[t]] : [],
  );

  const note = state(machine, hubVersion);

  const row = summary
    ? h.button.on("click", Message.Opened({ detail: machine.id }))
    : h.a.attr("href", AppRoute.AgentSettings.href({ search: { machine: machine.id } }));

  return row
    .class(
      "flex w-full min-h-18 items-center gap-2.5 px-4 py-2 text-start hover:bg-surface-raised focus-visible:-outline-offset-3",
    )
    .children(
      MachineArt(h, { key: key + machine.id, machine, className: "w-6 shrink-0" }),
      h.span.class("min-w-0 flex-1 space-y-0.5").children(
        h.span.class("block font-semibold wrap-anywhere").children(machineLabel(machine)),
        h.span.class("block text-xs text-ink-muted").children(
          h.span.class(
            "me-1.5 inline-block size-1.5 rounded-full",
            connection._tag === "Online" ? "bg-clean" : "bg-ink-muted",
          ),
          connection._tag === "Online"
            ? "Online"
            : connection.lastSeenAt
              ? h.span.children(
                  "Seen ",
                  RelativeTime(h, {
                    key: key + "-seen-" + machine.id,
                    props: { at: connection.lastSeenAt, format: "age" },
                  }),
                )
              : "Offline",
          " · " + machine.info.agentVersion,
        ),
        summary &&
          h.span
            .class("block text-[0.8125rem] text-ink-muted")
            .children(
              !allowed(machine)
                ? "Permissions unknown"
                : names.length
                  ? h.span.children(h.strong.class("text-ink").children("On  "), names.join(" · "))
                  : "No permissions on",
            ),
        note && h.span.class("block text-xs text-ink-muted").children(note),
      ),
      Icon(h, ChevronRight, "size-3.5 text-ink-muted"),
    );
}

function reason(machine: Machine, op: AgentSetting) {
  return settingProblem(capabilities(machine), target(machine).revision, op);
}

function toggle(h: H, machine: Machine, tier: AgentPermission, admin: boolean, detail: boolean) {
  if (!supportsPermission(machine, tier)) {
    return h.span
      .class("sr-only")
      .children(permissionNames[tier] + " on " + machineLabel(machine) + " · Not available");
  }

  const tiers = allowed(machine);
  const on = isAllowed(machine, tier);
  const pending = h.isRunning(Save);
  const op = permission(tier, !on);
  const blocked = reason(machine, op);

  const locked =
    Boolean(blocked) &&
    Boolean(capabilities(machine)?.settings) &&
    !on &&
    (!tiers?.includes("management") || transfer(tier));

  const direct =
    !on &&
    tier === "containers" &&
    !tiers?.includes("container-control") &&
    !tiers?.includes("container-cleanup");

  const name = permissionNames[tier] + " on " + machineLabel(machine);
  const off = locked ? "Off · Set on the machine" : "Off";
  const status = on === undefined ? "Unknown" : on ? "On" : off;
  const symbol = on ? Check : locked ? LockKeyhole : Minus;
  const cell = on !== undefined ? Icon(h, symbol, on ? "size-5" : "size-4") : "?";

  if (!admin || !capabilities(machine)?.settings || !tiers?.includes("management")) {
    if (detail) {
      return h.span.class("font-medium").children(on ? "On" : on === false ? "Off" : "Unknown");
    }

    return h.span
      .attr("title", name + " · " + status)
      .class("flex min-h-11 items-center justify-center", on ? "text-clean" : "text-ink-muted")
      .children(h.span.class("sr-only").children(name + " · " + status), cell);
  }

  const action = blocked
    ? Message.Opened({ detail: machine.id })
    : (direct ? Message.Submitted : Message.Reviewed)({
        targets: [target(machine)],
        operation: op,
      });

  return h.button
    .attrs({ "aria-label": name + " · " + status, title: blocked ?? verb(!on) + " " + name })
    .disabled(Boolean(blocked) && detail)
    .attr("aria-disabled", pending ? "true" : undefined)
    .class(
      "flex min-h-11 w-full items-center justify-center rounded-md enabled:hover:bg-accent-soft focus-visible:-outline-offset-2",
      detail && "border border-line px-3",
      on ? "text-clean" : "text-ink-muted",
    )
    .on("click", () => (pending ? undefined : action))
    .children(detail ? (blocked ? status : verb(!on)) : cell);
}

function turnOffWarning(tier: AgentPermission) {
  if (transfer(tier)) {
    return "Transfers stop at the next file. Completed files and the folder list stay in place.";
  }

  if (tier === "library-folders") {
    return "Its folders leave the Library until you turn this on again. The folder list stays in place.";
  }

  return tier === "repositories"
    ? "Its repos leave the dashboard, including any in the Trash, until you turn this on again. Work already running may finish."
    : "The agent will refuse new requests. Work already running may finish.";
}

function warning(op: AgentSetting, machine?: Machine, folders?: AgentFolders) {
  return AgentSetting.match(op, {
    Permission: ({ allow, tier }) => (allow ? consequences[tier] : turnOffWarning(tier)),
    Include: () => "Past and future sessions from this folder can be sent to the hub.",
    Exclude: () =>
      "Stop sending sessions from this folder. Sessions already collected stay on the hub.",
    RemoveTransferFolder: () =>
      "Files stay in place. Removing the last folder turns this permission off.",
    ShowInLibrary: () => {
      if (!foldersOpenedBy(op, machine && capabilities(machine))) {
        return libraryFolderWarnings.ShowInLibrary;
      }

      const saved = openedFolders(folders, op, machine)?.length;

      return `${libraryFolderWarnings.ShowInLibrary} ${saved ? libraryFolderWarnings.turnsOnSaved : libraryFolderWarnings.turnsOn}`;
    },
    HideFromLibrary: () =>
      folders?.library?.length === 1
        ? `${libraryFolderWarnings.HideFromLibrary} ${libraryFolderWarnings.lastTurnsOff}`
        : libraryFolderWarnings.HideFromLibrary,
  });
}

function confirmation(h: H, model: Model, machine: Machine) {
  const review = model.review;

  if (!review || !review.targets.some((t) => t.machineId === machine.id)) {
    return null;
  }

  const op = review.operation;
  const t = target(machine);
  const stale = !review.targets.some((r) => same(t, r));
  const folders = folderList(model, t);

  const roots = openedFolders(folders, op, machine);

  const title =
    op._tag === "Permission"
      ? verb(op.allow) + " " + quotedPermission(op.tier)
      : {
          Exclude: "Exclude folder",
          Include: "Remove exclusion",
          RemoveTransferFolder: "Remove folder",
          ShowInLibrary: "Show folder in the Library",
          HideFromLibrary: "Stop showing folder",
        }[op._tag];

  return h.div
    .key(JSON.stringify(op))
    .onMount(focusReview())
    .on("keydown", ({ key }) => (key === "Escape" ? Message.Cancelled() : undefined))
    .class("space-y-2 bg-surface-raised px-4 py-3 wrap-anywhere")
    .children(
      h.strong.children(title + " on " + machineLabel(machine) + "?"),
      "path" in op && h.code.class("block").children(shownFolder(op.path)),
      h.p.children(
        stale ? "Settings changed. Review this change again." : warning(op, machine, folders),
      ),
      roots?.map((path) => h.code.class("block").children(shownFolder(path))),
      h.div.class("flex flex-wrap justify-end gap-2").children(
        Button(h, { onPress: Message.Cancelled() }).children("Cancel"),
        Button(h, {
          tone: "primary",
          disabled: stale || h.isRunning(Save) || (opensFolders(op) && !roots?.length),
          onPress: Message.Submitted(review),
        }).children(op._tag === "Permission" ? verb(op.allow) : title),
      ),
    );
}

const headings = {
  repositories: "Show",
  git: "Git",
  cleanup: "Clean up",
  update: "Updates",
  sessions: "Sessions",
  containers: "Show",
  "container-control": "Control",
  "container-cleanup": "Clean up",
  send: "Send",
  receive: "Receive",
  "t3-projects": "Projects",
  skills: "Install",
  "library-folders": "Folders",
} satisfies Record<AgentPermission, string>;

const groups = [
  ["Repos and package caches", 3],
  ["Agent", 2],
  ["Containers", 3],
  ["Files", 2],
  ["T3 Code", 1],
  ["Skills", 1],
  ["Library", 1],
] as const;

const searchRef = Html.ref("Search agents", "input");

const choose = (bulk: AgentPermission | null, allow = true) =>
  Message.ChosePermission({ bulk, allow });

const back = Message.Opened({ detail: null });

const keepPermissionVisible = Mount.make("KeepPermissionVisible", {}, (grid: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const reveal = () => {
        const focused = grid.querySelector<HTMLElement>(
          "td:not([colspan]) :focus-visible, th[scope=col] :focus-visible",
        );

        focused?.scrollIntoView({ block: "nearest", inline: "nearest" });
      };

      const edges = () => {
        grid.toggleAttribute(
          "data-more",
          grid.scrollLeft + grid.clientWidth < grid.scrollWidth - 1,
        );
      };

      const observer = new ResizeObserver(() => {
        reveal();
        edges();
      });

      observer.observe(grid);
      grid.addEventListener("focusin", reveal);
      grid.addEventListener("scroll", edges);

      return () => {
        observer.disconnect();
        grid.removeEventListener("focusin", reveal);
        grid.removeEventListener("scroll", edges);
      };
    }),
    (close) => Effect.sync(close),
  ).pipe(Effect.as(Component.noop)),
);

const sticky = "sticky left-0 z-10 w-60 min-w-60 bg-surface border-e border-line";

function list(h: H, model: Model, fleet: Fleet, admin: boolean) {
  const permitted = fleet.machines.filter(supportsAnyPermission);

  const machines = permitted.filter((m) =>
    machineLabel(m).toLowerCase().includes(model.search.trim().toLowerCase()),
  );

  const online = permitted.filter((m) => capabilities(m)).length;

  return SettingsSection(h, {
    title: "Agent permissions",
    status: h.span.children(String(online) + " of " + String(permitted.length) + " online"),
    children: [
      h.div.class("space-y-2.5 px-5 py-3 max-xs:px-3").children(
        SearchBox(h, {
          inputRef: searchRef,
          label: "Search machines",
          placeholder: "Search machines",
          shortcut: false,
          value: model.search,
          className: "w-full @min-[28rem]:max-w-64",
          onSearch: (search) => Message.Searched({ search }),
          onClear: Message.Searched({ search: "" }),
        }),
        admin
          ? permitted.length > 0 &&
              Button(h, {
                className: "w-full min-h-11 @min-[28rem]:hidden",
                tone: "primary",
                onPress: choose(null),
              }).children(Icon(h, SlidersHorizontal), "Change permission")
          : h.p.class("text-ink-muted").children("Sign in as an admin to change permissions."),
      ),
      !machines.length &&
        h.p
          .class("p-5")
          .children(
            model.search
              ? "No machines match your search."
              : fleet.machines.length > 0
                ? "The agents on your machines have no permissions to change."
                : "Pair a machine to see its permissions.",
          ),
      h.div
        .class("@min-[28rem]:hidden")
        .children(
          machines.map((m) =>
            h.div.key(m.id).children(identity(h, m, fleet.hubVersion, "mobile", true)),
          ),
        ),
      Boolean(machines.length) &&
        h.div.class("hidden @min-[28rem]:block").children(
          h.div
            .class(
              "relative overflow-x-auto scroll-ps-60 data-more:shadow-[inset_-10px_0_10px_-10px_var(--ink-muted)]",
            )
            .onMount(keepPermissionVisible())
            .attrs({ role: "region", "aria-label": "Agent permissions", tabindex: "0" })
            .children(
              h.table.class("w-full border-separate border-spacing-0 text-[0.8125rem]").children(
                h.thead.class("bg-surface-raised").children(
                  h.tr.children(
                    h.th
                      .attr("rowspan", "2")
                      .class(
                        sticky + " border-b border-line text-left ps-4 font-normal text-ink-muted",
                      )
                      .children("Machine"),
                    groups.map(([group, count]) =>
                      h.th
                        .attrs({ colspan: String(count), scope: "colgroup" })
                        .class("pt-2 font-semibold")
                        .children(group),
                    ),
                  ),
                  h.tr.children(
                    AgentPermission.literals.map((tier) =>
                      h.th
                        .attr("scope", "col")
                        .class("min-w-20 border-b border-line font-normal")
                        .children(
                          admin
                            ? h.button
                                .attr("aria-label", "Change " + quotedPermission(tier))
                                .class(
                                  "w-full px-1 pb-1 min-h-9 text-accent-text hover:underline focus-visible:-outline-offset-2",
                                )
                                .on("click", choose(tier))
                                .children(headings[tier])
                            : headings[tier],
                        ),
                    ),
                  ),
                ),
                machines.map((m) =>
                  h.tbody.key(m.id).children(
                    h.tr.class("group/row " + rowHighlight).children(
                      h.th
                        .attr("scope", "row")
                        .class(
                          sticky +
                            " font-normal " +
                            stickyCellOutline +
                            "group-hover/row:bg-row-hover group-has-focus-visible/row:bg-row-hover",
                        )
                        .children(identity(h, m, fleet.hubVersion, "row")),
                      AgentPermission.literals.map((tier) =>
                        h.td
                          .class("px-1", !capabilities(m) && "opacity-65")
                          .children(toggle(h, m, tier, admin, false)),
                      ),
                    ),
                    model.review?.targets[0]?.machineId === m.id &&
                      h.tr.children(
                        h.td
                          .attr("colspan", String(AgentPermission.literals.length + 1))
                          .children(
                            h.div
                              .class("sticky left-0 w-[calc(100cqw-2px)]")
                              .children(confirmation(h, model, m)),
                          ),
                      ),
                  ),
                ),
              ),
            ),
          h.div
            .class(
              "flex items-center gap-2 px-5 py-3 border-t border-line text-ink-muted text-[0.8125rem]",
            )
            .children(
              Icon(h, Check, "text-clean"),
              "On",
              Icon(h, Minus, "ms-2"),
              "Off",
              Icon(h, LockKeyhole, "ms-2"),
              "Off · Set on the machine",
            ),
        ),
    ],
  });
}

function command(h: H, text: string, key: string) {
  return h.div.class("flex flex-wrap items-center gap-2").children(
    h.code.class("select-all wrap-anywhere").children(text),
    CopyButton(h, {
      key,
      props: {
        text: Redacted.make(text),
        label: "Copy command",
        tone: "secondary",
        whenCopied: "Copied the command",
        whenRefused: "Select the command and copy it.",
      },
    }),
  );
}

const folderHeadings = {
  excluded: "Excluded from session collection",
  send: "Send files from",
  receive: "Receive files in",
  library: "Shown in the Library",
};

function editedList(operation: AgentSetting): keyof typeof folderHeadings | null {
  if (operation._tag === "Permission") {
    return null;
  }

  if (operation._tag === "RemoveTransferFolder") {
    return operation.receive ? "receive" : "send";
  }

  return operation._tag === "Exclude" || operation._tag === "Include" ? "excluded" : "library";
}

function folderEditor(h: H, model: Model, m: Machine) {
  const t = target(m);
  const folders = folderList(model, t);
  const exclusion = model.path.trimStart();
  const shown = model.libraryPath.trimStart();

  if (!folders) {
    return h.div
      .class("p-4")
      .children(
        h.isRunning(ReadFolders)
          ? "Loading folders…"
          : Button(h, { onPress: Message.RequestedFolders({ target: t }) }).children(
              "Reload folders",
            ),
      );
  }

  const review = (operation: AgentSetting) => Message.Reviewed({ operation, targets: [t] });

  const home = m.info.homeDirectory.replace(/\/+$/, "");
  const insideHome = shown.startsWith(home + "/");

  const addFolder = (
    label: string,
    example: string,
    value: string,
    typed: (path: string) => typeof Message.Type,
    operation: AgentSetting,
    action: string,
    choosable = true,
  ) =>
    h.div.class("flex flex-wrap gap-2 @max-[26rem]:flex-col").children(
      h.input
        .attrs({ "aria-label": label, placeholder: example })
        .class("min-w-0 flex-1 rounded-md border border-line bg-surface px-3 py-2")
        .value(value)
        .on("input", ({ value: path }) => typed(path)),
      Button(h, {
        disabled: !(choosable && "path" in operation && operation.path.startsWith("/")),
        onPress: review(operation),
      }).children(action),
    );

  const mac = m.info.platform === "darwin";

  const onMachine = (tier: "send" | "receive") => () =>
    h.div
      .class("space-y-1")
      .children(
        h.p.class("text-ink-muted").children("Add folders on the machine."),
        command(h, "fleetfrog agent allow " + tier + " <folder>", tier),
      );

  const adders = {
    excluded: () =>
      addFolder(
        "Folder to exclude",
        mac ? "/Users/you/Private" : "/home/you/private",
        model.path,
        (path) => Message.TypedPath({ path }),
        { _tag: "Exclude", path: exclusion },
        "Exclude folder",
      ),
    send: onMachine("send"),
    receive: onMachine("receive"),
    library: () => [
      addFolder(
        "Folder to show in the Library",
        mac ? "/Users/you/Documents" : "/home/you/documents",
        model.libraryPath,
        (path) => Message.TypedLibraryPath({ path }),
        { _tag: "ShowInLibrary", path: shown },
        "Show folder",
        insideHome,
      ),
      shown !== "" && !shown.startsWith("/") && h.p.children("Enter the folder's full path."),
      shown.startsWith("/") &&
        !insideHome &&
        h.div
          .class("space-y-1")
          .children(
            h.p.children(
              "From here you can show folders inside ",
              h.code.children(shownFolder(home)),
              ". To show this one, run this on the machine.",
            ),
            command(h, "fleetfrog agent allow library-folders " + shellWord(shown), "library"),
          ),
    ],
  };

  const lists = [
    "excluded",
    "send",
    "receive",
    ...(folders.library ? (["library"] as const) : []),
  ] as const;

  return h.div.class("divide-y divide-line").children(
    lists.map((key) =>
      h.div.class("space-y-3 p-4").children(
        h.h3.class("font-semibold").children(folderHeadings[key]),
        (folders[key] ?? []).map((path) =>
          h.div.class("flex flex-wrap items-center justify-between gap-2").children(
            h.code.class("wrap-anywhere").children(shownFolder(path)),
            Button(h, {
              onPress: review(
                key === "excluded"
                  ? { _tag: "Include", path }
                  : key === "library"
                    ? { _tag: "HideFromLibrary", path }
                    : { _tag: "RemoveTransferFolder", path, receive: key === "receive" },
              ),
            }).children("Remove"),
          ),
        ),
        adders[key](),
        model.review && editedList(model.review.operation) === key && confirmation(h, model, m),
      ),
    ),
  );
}

function agentDetail(h: H, model: Model, fleet: Fleet, id: MachineId, admin: boolean) {
  const m = fleet.machines.find((entry) => entry.id === id);

  if (!m) {
    return h.p.children("This machine is no longer paired.");
  }

  const caps = capabilities(m);
  const managed = caps?.allowedTiers.includes("management");
  const permitted = supportsAnyPermission(m);

  return SettingsSection<typeof Message.Type, Hub | Scope.Scope>(h, {
    title: machineLabel(m),
    children: [
      h.div
        .class("space-y-2 p-4")
        .children(
          h.p.children("Agent " + m.info.agentVersion + " · " + (caps ? "Online" : "Offline")),
          admin &&
            caps?.settings &&
            !managed &&
            h.div
              .class("space-y-2")
              .children(
                h.p.children("To manage permissions here, run this on the machine."),
                command(h, "fleetfrog agent allow management", "management"),
                h.p
                  .class("text-ink-muted")
                  .children(
                    "Hub admins can turn permissions on or off, including ones that delete work or Docker volumes. They can also see and change this machine's excluded and shared folders, and choose the folders it shows in the Library.",
                  ),
              ),
          !permitted && h.p.children("This agent has no permissions to change."),
          permitted &&
            !caps &&
            h.p.children("Last reported permissions. Reconnect to make changes."),
          permitted &&
            caps &&
            !caps.settings &&
            h.p.children(
              caps.policyReadable
                ? "Update the agent to manage permissions."
                : "Fix the policy file on the machine first.",
            ),
          permitted && !admin && h.p.children("Sign in as an admin to change permissions."),
        ),
      admin && AgentUpdate(h, { key: "update", props: { fleet, machine: m } }),
      admin &&
        managed &&
        h.div.class("flex gap-2 px-4 py-2").children(
          Button(h, {
            tone: !model.showFolders ? "primary" : "quiet",
            onPress: Message.Opened({ detail: id }),
          }).children("Permissions"),
          Button(h, {
            tone: model.showFolders ? "primary" : "quiet",
            onPress: Message.RequestedFolders({ target: target(m) }),
          }).children("Folders"),
        ),
      model.showFolders && managed && admin
        ? folderEditor(h, model, m)
        : h.div.children(
            AgentPermission.literals.map((tier) => {
              if (!supportsPermission(m, tier)) {
                return null;
              }

              const blocked = reason(m, permission(tier, !isAllowed(m, tier)));

              const reviewing =
                model.review?.operation._tag === "Permission" &&
                model.review.operation.tier === tier;

              return h.div
                .key(tier)
                .children(
                  h.div
                    .class("flex items-center justify-between gap-4 p-4")
                    .children(
                      h.div
                        .class("min-w-0")
                        .children(
                          h.strong.children(permissionNames[tier]),
                          h.p.class("text-ink-muted").children(consequences[tier]),
                          blocked && managed && h.p.children(blocked),
                        ),
                      h.div.class("shrink-0").children(toggle(h, m, tier, admin, true)),
                    ),
                  reviewing && confirmation(h, model, m),
                );
            }),
          ),
    ],
  });
}

function eligible(m: Machine, tier: AgentPermission, allow: boolean) {
  const caps = capabilities(m);

  if (!caps) {
    return "Offline";
  }

  if (!caps.settings) {
    return caps.policyReadable ? "Update required" : "Check policy";
  }

  if (allowsPermission(caps, tier) === allow) {
    return allow ? "Already on" : "Already off";
  }

  if (!caps.allowedTiers.includes("management")) {
    return "Not managed from here";
  }

  return reason(m, permission(tier, allow));
}

const focusChoices = Mount.make("AgentPermissionChoices", {}, (choices: HTMLElement) =>
  Effect.sync(() => {
    requestAnimationFrame(() => {
      choices.querySelector<HTMLElement>("button")?.focus();
      choices.scrollIntoView({ block: "nearest" });
    });

    return Component.noop;
  }),
);

function bulkChange(h: H, model: Model, machines: readonly Machine[], tier: AgentPermission) {
  const { allow, selected } = model;
  const op = permission(tier, allow);

  const rows = machines.flatMap((m) =>
    supportsPermission(m, tier)
      ? [{ machine: m, t: target(m), why: eligible(m, tier, allow) }]
      : [],
  );

  const choices = rows.flatMap(({ why, t }) => (why ? [] : [t]));
  const targets = choices.filter((t) => selected.some((s) => same(t, s)));
  const all = targets.length === choices.length;

  const notReady =
    allow &&
    needsFolders(tier) &&
    targets.some((t) => !openedFolders(folderList(model, t), op)?.length);

  return SettingsSection(h, {
    title: permissionNames[tier],
    children: [
      h.div
        .onMount(focusChoices())
        .class("space-y-3 p-4")
        .children(
          h.p.children(warning(op)),
          h.div.class("flex gap-1").children(
            [true, false].map((on) =>
              Button(h, {
                tone: allow === on ? "primary" : "quiet",
                onPress: choose(tier, on),
              }).children(verb(on)),
            ),
          ),
        ),
      Boolean(choices.length) &&
        h.label
          .class("flex min-h-12 items-center gap-3 bg-surface-raised px-4 font-semibold")
          .children(
            h.input
              .attr("type", "checkbox")
              .checked(all)
              .on("change", Message.Selected({ selected: all ? [] : choices })),
            "Select all " + String(choices.length),
          ),
      ...rows.flatMap(({ machine, t, why }) => {
        if (why) {
          return [];
        }

        const checked = targets.some((s) => same(t, s));
        const next = checked ? targets.filter((s) => !same(t, s)) : [...targets, t];
        const roots = openedFolders(folderList(model, t), op);

        return [
          h.label
            .key(t.machineId)
            .class("flex min-h-13 items-center gap-3 px-4 py-2", checked && "bg-accent-soft")
            .children(
              h.input
                .attr("type", "checkbox")
                .checked(checked)
                .on("change", Message.Selected({ selected: next })),
              h.span.class("min-w-0 font-medium").children(
                MachineLabel(h, { key: t.machineId, machine }),
                roots?.map((path) =>
                  h.code.class("block text-xs wrap-anywhere").children(shownFolder(path)),
                ),
              ),
            ),
        ];
      }),
      choices.length < rows.length &&
        h.h3.class("bg-surface-raised px-4 py-2 font-medium").children("No change"),
      ...rows.flatMap(({ machine, t, why }) =>
        why
          ? [
              h.div
                .key(t.machineId)
                .class("flex min-h-12 items-center justify-between gap-2 px-4 py-2")
                .children(
                  MachineLabel(h, { key: t.machineId, machine }),
                  h.span.class("max-w-1/2 text-right text-xs text-ink-muted").children(why),
                ),
            ]
          : [],
      ),
      h.div.class("flex flex-wrap justify-end gap-2 border-t border-line p-4").children(
        Button(h, { onPress: back }).children("Cancel"),
        Button(h, {
          tone: "primary",
          disabled: !targets.length || notReady || h.isRunning(Save),
          onPress: Message.Submitted({ operation: op, targets }),
        }).children(
          verb(allow) +
            " for " +
            String(targets.length) +
            (targets.length === 1 ? " machine" : " machines"),
        ),
      ),
    ],
  });
}

export const AgentSettings = Html.component({
  name: "AgentSettings",
  props: Schema.Struct({ admin: Schema.Boolean, route: AppRoute.subset(["AgentSettings"]) }),
  model: Model,
  message: Message,
  queries: { fleet: fleetQuery },
})
  .make({
    init: ($) => ({ ...initial, detail: $.props.route.search.machine ?? null }),
    update: {
      Searched: ($, { search }) => $.evolve({ search, review: null }),
      Opened: ($, { detail }) => $.set({ ...initial, detail, search: $.model.search }),
      ChosePermission: ($, { bulk, allow }) => {
        const next = $.set({ ...initial, bulk, allow, choosing: !bulk });

        if (!bulk || !allow || !needsFolders(bulk)) {
          return next;
        }

        const machines = currentFleet($.queries.fleet)?.machines ?? [];

        return next.run(
          ReadFolders.make({
            targets: machines.flatMap((m) => (eligible(m, bulk, allow) ? [] : [target(m)])),
          }),
        );
      },
      Selected: ($, { selected }) => {
        const next = $.evolve({ selected });
        const { bulk, allow } = $.model;

        if (!bulk || !allow || !needsFolders(bulk)) {
          return next;
        }

        const targets = selected.filter((t) => !folderList($.model, t));

        return targets.length ? next.run(ReadFolders.make({ targets })) : next;
      },
      Reviewed: ($, { targets, operation }) => {
        const next = $.evolve({ review: { targets, operation }, problem: "", notice: "" });

        return opensFolders(operation) ? next.run(ReadFolders.make({ targets })) : next;
      },
      Cancelled: ($) => $.evolve({ review: null, problem: "" }),
      Submitted: ($, { targets, operation }) =>
        $.evolve({ problem: "", notice: "" }).run(Save.make({ targets, operation })),
      Saved: ($, { notice, problem }) => {
        const added = $.model.review?.operation._tag;

        if (problem && (added === "Exclude" || added === "ShowInLibrary")) {
          return $.evolve({ problem, review: null });
        }

        return $.evolve({
          notice,
          problem,
          review: null,
          selected: [],
          bulk: null,
          showFolders: false,
          folders: [],
          path: "",
          libraryPath: "",
        });
      },
      RequestedFolders: ($, { target: t }) =>
        $.evolve({ showFolders: true, folders: [], review: null, problem: "" }).run(
          ReadFolders.make({ targets: [t] }),
        ),
      ReceivedFolders: ($, { folders, problem }) =>
        $.evolve({
          folders: [...folders, ...$.model.folders.filter((f) => !folders.some((t) => same(t, f)))],
          problem,
        }),
      TypedPath: ($, { path }) => $.evolve({ path }),
      TypedLibraryPath: ($, { path }) => $.evolve({ libraryPath: path }),
    },
    view: (h, model) => {
      const current = currentFleet(h.queries.fleet);

      if (!current) {
        return waitingForHub(h, h.queries.fleet, "settings", "Hub");
      }

      const { admin } = h.props;

      const fleet = {
        ...current,
        machines: current.machines.map((m) => permissionTarget(m, current.machines)),
      };

      const content = () => {
        if (model.detail) {
          return agentDetail(h, model, fleet, model.detail, admin);
        }

        if (model.bulk) {
          return bulkChange(h, model, fleet.machines, model.bulk);
        }

        if (!model.choosing) {
          return list(h, model, fleet, admin);
        }

        return SettingsSection(h, {
          title: "Change permission",
          children: AgentPermission.literals.map((tier) =>
            h.button
              .class(
                "flex w-full items-center justify-between gap-3 p-4 text-start hover:bg-surface-raised",
              )
              .on("click", choose(tier))
              .children(
                h.span.children(
                  h.strong.children(permissionNames[tier]),
                  h.span.class("block text-ink-muted").children(consequences[tier]),
                ),
                Icon(h, ChevronRight),
              ),
          ),
        });
      };

      return SidebarPage(h, {
        title: "Agents",
        content: [
          h.div.class("@container space-y-4 text-sm").children(
            h.props.route.search.machine
              ? h.a
                  .attr("href", AppRoute.AgentSettings.href({ search: {} }))
                  .class(
                    "inline-flex min-h-9 items-center gap-2 rounded-md px-3 font-medium text-ink-muted hover:bg-surface-raised hover:text-ink",
                  )
                  .children(Icon(h, ArrowLeft), "Agents")
              : (model.detail || model.choosing || model.bulk) &&
                  Button(h, { tone: "quiet", onPress: back }).children(
                    Icon(h, ArrowLeft),
                    "Agents",
                  ),
            model.notice && h.p.attr("role", "status").children(model.notice),
            model.problem &&
              h.p.attr("role", "alert").class("text-danger wrap-anywhere").children(model.problem),
            content(),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide([Save.layer, ReadFolders.layer]));
