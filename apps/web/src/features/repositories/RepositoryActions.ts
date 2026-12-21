import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import {
  ArrowDownToLine,
  Check,
  CloudDownload,
  Ellipsis,
  FolderDown,
  FolderPlus,
  Pin,
  PinOff,
} from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { MenuItem, moreButtonClass } from "#/ui/MenuItem.ts";
import { Fleet, Repository } from "@fleetfrog/protocol/domain/fleet";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { RepositoryGroupId } from "@fleetfrog/protocol/domain/repositoryLayout";

import { canFetch, canPull, cloneBlocker } from "../actions/actionAvailability.ts";
import { ready, submission } from "../actions/ActionForm.ts";
import { CloneDialog } from "../actions/CloneDialog.ts";
import { PullDialog } from "../actions/PullDialog.ts";
import { batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { moveToGroup, setPinned } from "../projects/layoutChanges.ts";
import { groupOf } from "../projects/projectLayout.ts";
import { CurrentLayout, RepositoryLayoutService } from "../projects/RepositoryLayoutService.ts";
import { GroupDialog } from "./GroupDialog.ts";

const trigger = Html.ref("Repository actions", "button");
const focusTrigger = HtmlCommand.focus(trigger, () => Component.noop);
const Target = Schema.Struct({ fleet: Fleet, repository: Repository });

const Change = Schema.TaggedUnion({
  Pin: { pinned: Schema.Boolean },
  Move: { groupId: Schema.NullOr(RepositoryGroupId) },
});

class PlaceRepository extends Command.Service<PlaceRepository>()("web/PlaceRepository", {
  args: { key: RepositoryKey, change: Change },
  success: Schema.Void,
  error: Schema.String,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      RepositoryLayoutService,
      (service) =>
        ({ key, change }) =>
          service
            .change((layout) =>
              change._tag === "Pin"
                ? setPinned(layout, key, change.pinned)
                : moveToGroup(layout, key, change.groupId),
            )
            .pipe(Effect.uninterruptible),
    ),
  );
}

const Dialog = Schema.TaggedUnion({
  Pull: Target.fields,
  Clone: Target.fields,
  Group: { id: RepositoryGroupId },
});

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  ChangedOpen: { open: Schema.Boolean },
  RequestedFetch: {},
  Opened: { dialog: Dialog },
  Closed: {},
  ChosePlacement: { change: Change },
  FailedPlacement: { error: Schema.String },
});

export const RepositoryActions = Html.component({
  name: "RepositoryActions",
  props: Target,
  model: Schema.Struct({
    ...submission,
    open: Schema.Boolean,
    dialog: Schema.NullOr(Dialog),
    placementError: Schema.NullOr(Schema.String),
  }),
  queries: { layout: { query: CurrentLayout, args: () => ({}) } },
  message: Message,
  restore: false,
})
  .make({
    init: () => ({ ...ready, open: false, dialog: null, placementError: null }),
    update: {
      ChangedOpen: ($, { open }) => $.evolve({ open }),
      Opened: ($, { dialog }) => $.evolve({ open: false, dialog }),
      Closed: ($) => $.evolve({ dialog: null }).run(focusTrigger),
      RequestedFetch: ($) =>
        $.model.pending
          ? $.model
          : $.evolve({ pending: true, error: null, placementError: null }).run(
              startBatch({
                _tag: "Fetch",
                scope: { _tag: "Repository", repositoryKey: $.props.repository.key },
              }),
            ),
      Started: ($) => $.evolve({ ...ready, open: false }),
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
      ChosePlacement: ($, { change }) =>
        $.evolve({ error: null, placementError: null }).run(
          PlaceRepository.make({ key: $.props.repository.key, change }).pipe(
            Command.match({
              onFailure: (error) => Message.FailedPlacement({ error }),
              onSuccess: () => Message.ChangedOpen({ open: false }),
            }),
          ),
        ),
      FailedPlacement: ($, { error }) => $.evolve({ placementError: error }),
    },
    view: (h, { open, dialog, pending, error, placementError }) => {
      const { fleet, repository } = h.props;
      const layout = AsyncResult.isSuccess(h.queries.layout) ? h.queries.layout.value : null;
      const busy = pending || h.isRunning(PlaceRepository);
      const pinned = layout?.pinned.includes(repository.key) ?? false;
      const current = layout && groupOf(layout, repository);
      const holders = new Set(repository.checkouts.map(({ machineId }) => machineId));

      const canClone = fleet.machines.some(
        (machine) => !holders.has(machine.id) && cloneBlocker(machine) === null,
      );

      const scope = { _tag: "Repository", repositoryKey: repository.key } as const;
      const close = () => Message.Closed();
      const onEmit = { Closed: close, Started: close };

      return h.div.class("contents").children(
        Menu(h, {
          key: "actions",
          label: `Actions for ${repository.label}`,
          open,
          triggerRef: trigger,
          initialFocus: false,
          onOpenChange: (next) => Message.ChangedOpen({ open: next }),
          triggerClass: moreButtonClass,
          trigger: [Icon(h, Ellipsis)],
          content: !open
            ? []
            : [
                MenuItem(
                  h,
                  CloudDownload,
                  pending ? "Starting…" : "Fetch on every machine",
                  Message.RequestedFetch(),
                  { busy, disabled: !canFetch(fleet, [repository]) },
                ),
                MenuItem(
                  h,
                  ArrowDownToLine,
                  "Pull on every machine",
                  Message.Opened({ dialog: { _tag: "Pull", fleet, repository } }),
                  { busy, disabled: !canPull(fleet, scope) },
                ),
                MenuItem(
                  h,
                  FolderDown,
                  "Clone to another machine",
                  Message.Opened({ dialog: { _tag: "Clone", fleet, repository } }),
                  { busy, disabled: !canClone },
                ),
                h.div.class("my-1 border-t border-line"),
                MenuItem(
                  h,
                  pinned ? PinOff : Pin,
                  pinned ? "Unpin" : "Pin to top",
                  Message.ChosePlacement({ change: { _tag: "Pin", pinned: !pinned } }),
                  { busy, disabled: layout === null },
                ),
                h.div.class("my-1 border-t border-line"),
                h.p.class("px-3 pt-1 pb-0.5 text-xs font-medium text-ink-muted").children("Group"),
                h.div.class("max-h-56 overflow-auto overscroll-contain").children(
                  layout?.groups.map((group) => {
                    const member = group.id === current?.id;

                    return MenuItem(
                      h,
                      Check,
                      group.name,
                      Message.ChosePlacement({
                        change: { _tag: "Move", groupId: member ? null : group.id },
                      }),
                      { pressed: member, busy },
                    ).key(group.id);
                  }) ?? [],
                ),
                MenuItem(
                  h,
                  FolderPlus,
                  "New group…",
                  () =>
                    Message.Opened({
                      dialog: {
                        _tag: "Group",
                        id: RepositoryGroupId.make(SecureRandom.uuidV4Unsafe()),
                      },
                    }),
                  { busy },
                ),
                h.p
                  .attr("role", "status")
                  .class("px-3 text-sm text-danger")
                  .children(error?.message ?? placementError),
              ],
        }),
        dialog?._tag === "Pull" &&
          PullDialog(h, {
            key: "pull",
            props: {
              fleet: dialog.fleet,
              scope: { _tag: "Repository", repositoryKey: dialog.repository.key },
            },
            onEmit,
          }),
        dialog?._tag === "Clone" &&
          CloneDialog(h, {
            key: "clone",
            props: { fleet: dialog.fleet, repository: dialog.repository },
            onEmit,
          }),
        dialog?._tag === "Group" &&
          GroupDialog(h, {
            key: dialog.id,
            props: {
              repositories: fleet.repositories,
              id: dialog.id,
              name: null,
              initialMembers: [repository.key],
            },
            onEmit: { Closed: close },
          }),
      );
    },
  })
  .pipe(Component.provide(PlaceRepository.layer), Component.provide(StartBatch.layer));
