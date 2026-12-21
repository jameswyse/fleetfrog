import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  CloudDownload,
  Ellipsis,
  FolderDown,
  Pencil,
  Trash2,
} from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { MenuItem, moreButtonClass } from "#/ui/MenuItem.ts";
import { plural } from "#/ui/plural.ts";
import { maximumGroupNameLength } from "@fleetfrog/protocol/domain/activity";
import { cloneSource } from "@fleetfrog/protocol/domain/cloneDestination";
import { Fleet, Repository } from "@fleetfrog/protocol/domain/fleet";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { RepositoryGroup, RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

import { canFetch, canPull, cloneBlocker } from "../actions/actionAvailability.ts";
import { ready, submission } from "../actions/ActionForm.ts";
import { PullDialog } from "../actions/PullDialog.ts";
import { batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { EditGrid, layoutFailure } from "./gridLayout.ts";
import { GroupAction } from "./gridMessages.ts";
import { GroupCloneDialog } from "./GroupCloneDialog.ts";

const trigger = Html.ref("Section actions", "button");
const focusTrigger = HtmlCommand.focus(trigger, () => Component.noop);
const Events = UiSchema.TaggedEnum({ OpenedGroup: { dialog: GroupAction } });

const Props = Schema.Struct({
  fleet: Fleet,
  group: Schema.NullOr(RepositoryGroup),
  title: Schema.String,
  repositories: Schema.Array(Repository),
  live: Schema.Boolean,
  managing: Schema.Boolean,
  layout: RepositoryLayout,
});

const Dialog = Schema.Literals(["Pull", "Clone"]);
const MoveSide = Schema.Literals(["Before", "After"]);

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  ChangedOpen: { open: Schema.Boolean },
  RequestedFetch: {},
  Opened: { dialog: Dialog, keys: Schema.Array(RepositoryKey) },
  Closed: {},
  OpenedGroup: { dialog: GroupAction },
  ChoseMove: { side: MoveSide },
  MovedGroup: {},
  FailedMove: { error: Schema.String },
});

const Model = Schema.Struct({
  ...submission,
  open: Schema.Boolean,
  dialog: Schema.NullOr(Dialog),
  chosen: Schema.Array(RepositoryKey),
  moveError: Schema.NullOr(Schema.String),
});

function sectionScope(title: string, keys: ReadonlyArray<RepositoryKey>) {
  const [first, ...others] = keys;

  return first === undefined
    ? null
    : {
        _tag: "Repositories" as const,
        groupName: title.slice(0, maximumGroupNameLength),
        repositoryKeys: [first, ...others] as const,
      };
}

export const SectionActions = Html.component({
  name: "SectionActions",
  props: Props,
  model: Model,
  message: Message,
  events: Events,
  restore: false,
})
  .make({
    init: () => ({
      ...ready,
      open: false,
      dialog: null,
      chosen: [],
      moveError: null,
    }),
    onPropsChange: (next, previous) =>
      previous.managing && !next.managing ? Message.Closed() : undefined,
    update: {
      ChangedOpen: ($, { open }) => $.evolve({ open }),
      Opened: ($, { dialog, keys }) => $.evolve({ open: false, dialog, chosen: keys }),
      OpenedGroup: ($, { dialog }) =>
        $.evolve({ open: false }).emit(Events.OpenedGroup({ dialog })),
      Closed: ($) => $.evolve({ dialog: null, chosen: [] }).run(focusTrigger),
      RequestedFetch: ($) => {
        if ($.model.pending) {
          return $.model;
        }

        const scope = sectionScope(
          $.props.title,
          $.props.repositories.map(({ key }) => key),
        );

        return scope === null
          ? $.model
          : $.evolve({ pending: true, error: null, moveError: null }).run(
              startBatch({ _tag: "Fetch", scope }),
            );
      },
      Started: ($) =>
        $.model.open ? $.evolve({ ...ready, open: false }).run(focusTrigger) : $.evolve(ready),
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
      ChoseMove: ($, { side }) => {
        const { group, layout } = $.props;

        if (group === null) {
          return $.model;
        }

        const index = layout.groups.findIndex(({ id }) => id === group.id);
        const target = side === "Before" ? layout.groups[index - 1] : layout.groups[index + 1];

        if (index === -1 || target === undefined) {
          return $.model;
        }

        return $.evolve({ moveError: null, error: null }).run(
          EditGrid.make({
            edit: { _tag: "Place", groupId: group.id, side, targetId: target.id },
          }).pipe(
            Command.match({
              onFailure: (error) => Message.FailedMove({ error: layoutFailure(error) }),
              onSuccess: () => Message.MovedGroup(),
            }),
          ),
        );
      },
      MovedGroup: ($) => ($.model.open ? $.run(focusTrigger) : $.model),
      FailedMove: ($, { error }) => $.evolve({ moveError: error }),
    },
    view: (h, { open, dialog, chosen, pending, error, moveError }) => {
      const { fleet, group, title, repositories, live, layout } = h.props;
      const keys = repositories.map(({ key }) => key);
      const scope = sectionScope(title, keys);
      const count = plural(repositories.length, "repository", "repositories");
      const fetchLabel = pending ? "Starting…" : `Fetch ${count}`;
      const groupIndex = group === null ? -1 : layout.groups.findIndex(({ id }) => id === group.id);
      const above = groupIndex > 0 ? layout.groups[groupIndex - 1] : undefined;
      const below = groupIndex === -1 ? undefined : layout.groups[groupIndex + 1];

      const canClone = fleet.machines.some(
        (machine) =>
          cloneBlocker(machine) === null &&
          repositories.some(
            (repository) =>
              cloneSource(repository) !== undefined &&
              !repository.checkouts.some(({ machineId }) => machineId === machine.id),
          ),
      );

      const busy = pending || h.isRunning(EditGrid);
      const dialogScope = sectionScope(title, chosen);
      const separator = repositories.length > 0 ? [h.div.class("my-1 border-t border-line")] : [];
      const close = () => Message.Closed();
      const onEmit = { Closed: close, Started: close };

      return h.div.class("contents").children(
        Menu(h, {
          key: "actions",
          label: `Actions for ${title}`,
          open,
          triggerRef: trigger,
          initialFocus: false,
          onOpenChange: (next) => Message.ChangedOpen({ open: next }),
          triggerClass: moreButtonClass,
          trigger: [Icon(h, Ellipsis)],
          content: !open
            ? []
            : [
                ...(repositories.length > 0
                  ? [
                      MenuItem(h, CloudDownload, fetchLabel, Message.RequestedFetch(), {
                        busy,
                        disabled: !live || scope === null || !canFetch(fleet, repositories),
                      }).key("fetch"),
                      MenuItem(
                        h,
                        ArrowDownToLine,
                        `Pull ${count}…`,
                        Message.Opened({ dialog: "Pull", keys }),
                        { busy, disabled: !live || scope === null || !canPull(fleet, scope) },
                      ).key("pull"),
                      MenuItem(
                        h,
                        FolderDown,
                        "Clone to a machine…",
                        Message.Opened({ dialog: "Clone", keys }),
                        { busy, disabled: !live || !canClone },
                      ).key("clone"),
                    ]
                  : []),
                ...(group !== null
                  ? [
                      ...separator,
                      MenuItem(
                        h,
                        Pencil,
                        "Edit group…",
                        Message.OpenedGroup({ dialog: { action: "Edit", group } }),
                        { busy },
                      ).key("edit"),
                      MenuItem(h, ArrowUp, "Move up", Message.ChoseMove({ side: "Before" }), {
                        busy,
                        disabled: above === undefined,
                      }).key("up"),
                      MenuItem(h, ArrowDown, "Move down", Message.ChoseMove({ side: "After" }), {
                        busy,
                        disabled: below === undefined,
                      }).key("down"),
                      MenuItem(
                        h,
                        Trash2,
                        "Delete group…",
                        Message.OpenedGroup({ dialog: { action: "Delete", group } }),
                        {
                          busy,
                        },
                      ).key("delete"),
                    ]
                  : []),
                h.p
                  .attr("role", "status")
                  .class("px-3 text-sm text-danger")
                  .children(moveError ?? error?.message),
              ],
        }),
        dialog === "Pull" &&
          dialogScope !== null &&
          PullDialog(h, {
            key: "pull",
            props: { fleet, scope: dialogScope },
            onEmit,
          }),
        dialog === "Clone" &&
          GroupCloneDialog(h, {
            key: "clone",
            props: {
              fleet,
              groupName: title.slice(0, maximumGroupNameLength),
              repositories: fleet.repositories.filter(({ key }) => chosen.includes(key)),
            },
            onEmit,
          }),
      );
    },
  })
  .pipe(Component.provide(EditGrid.layer), Component.provide(StartBatch.layer));
