import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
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

import { writeProblem } from "#/rpc/Hub.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { MenuItem, moreButtonClass } from "#/ui/MenuItem.ts";
import { notice } from "#/ui/notice.ts";
import { Repository } from "@fleetfrog/protocol/domain/fleet";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { RepositoryGroupId } from "@fleetfrog/protocol/domain/repositoryLayout";

import { canFetch, canPull, cloneBlocker } from "../actions/actionAvailability.ts";
import { ready, submission } from "../actions/ActionForm.ts";
import { actionStart, batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { LayoutError, layoutFailure, layoutProblem } from "./gridLayout.ts";
import { moveToGroup, setPinned } from "./layoutChanges.ts";
import { RepositoryFleet } from "./repositoryFleet.ts";
import { groupOf } from "./repositoryLayout.ts";
import { CurrentLayout, RepositoryLayoutService } from "./RepositoryLayoutService.ts";

const trigger = Html.ref("Repository actions", "button");
const focusTrigger = HtmlCommand.focus(trigger, () => Component.noop);
const placement = notice("repository-placement");
export const RepositoryTarget = Schema.Struct({ fleet: RepositoryFleet, repository: Repository });

const Change = Schema.TaggedUnion({
  Pin: { pinned: Schema.Boolean },
  Move: { groupId: Schema.NullOr(RepositoryGroupId) },
});

function placementVerb(change: typeof Change.Type) {
  if (change._tag === "Move") {
    return "move";
  }

  return change.pinned ? "pin" : "unpin";
}

class PlaceRepository extends Command.Service<PlaceRepository>()("web/PlaceRepository", {
  args: { key: RepositoryKey, change: Change },
  success: Schema.Void,
  error: LayoutError,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      RepositoryLayoutService,
      (service) =>
        ({ key, change }) =>
          service.change((layout) =>
            change._tag === "Pin"
              ? setPinned(layout, key, change.pinned)
              : moveToGroup(layout, key, change.groupId),
          ),
    ),
  );
}

export const RepositoryDialog = Schema.Union([
  Schema.Struct({ action: Schema.Literals(["Pull", "Clone"]), repository: RepositoryKey }),
  Schema.Struct({
    action: Schema.Literal("Create"),
    repository: RepositoryKey,
    id: RepositoryGroupId,
  }),
]);

const Events = UiSchema.TaggedEnum({ Opened: { dialog: RepositoryDialog } });

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  ChangedOpen: { open: Schema.Boolean },
  RequestedFetch: {},
  Opened: { dialog: RepositoryDialog },
  Closed: {},
  ChosePlacement: { change: Change },
  FailedPlacement: { change: Change, error: LayoutError },
});

export const RepositoryActionMenu = Html.component({
  name: "RepositoryActionMenu",
  props: Schema.Struct({ ...RepositoryTarget.fields, active: Schema.Boolean }),
  model: Schema.Struct({
    ...submission,
    open: Schema.Boolean,

    placementError: Schema.NullOr(Schema.String),
  }),
  queries: { layout: { query: CurrentLayout, args: () => ({}) } },
  reads: { toasts: { provider: ToastProvider, optional: true } },
  message: Message,
  events: Events,
})
  .make({
    init: () => ({ ...ready, open: false, placementError: null }),
    onPropsChange: (next, previous) =>
      previous.active && !next.active ? Message.Closed() : undefined,
    update: {
      ChangedOpen: ($, { open }) => $.evolve({ open }),
      Opened: ($, { dialog }) => $.evolve({ open: false }).emit(Events.Opened({ dialog })),
      Closed: ($) => $.run(focusTrigger),
      RequestedFetch: ($) =>
        $.model.pending
          ? $.model
          : $.evolve({ pending: true, error: null, placementError: null })
              .send(ToastProvider, actionStart.cleared)
              .run(
                startBatch({
                  _tag: "Fetch",
                  scope: { _tag: "Repository", repositoryKey: $.props.repository.key },
                }),
              ),
      Started: ($) => $.evolve({ ...ready, open: false }),
      FailedToConfirm: ($, { error }) =>
        $.model.open
          ? $.evolve({ pending: false, error })
          : $.evolve({ pending: false }).send(
              ToastProvider,
              actionStart.unfinished("fetch", writeProblem(error)),
            ),
      ChosePlacement: ($, { change }) =>
        $.evolve({ error: null, placementError: null })
          .send(ToastProvider, placement.cleared)
          .run(
            PlaceRepository.make({ key: $.props.repository.key, change }).pipe(
              Command.match({
                onFailure: (error) => Message.FailedPlacement({ change, error }),
                onSuccess: () => Message.ChangedOpen({ open: false }),
              }),
            ),
          ),
      FailedPlacement: ($, { change, error }) =>
        $.model.open
          ? $.evolve({ placementError: layoutFailure(error) })
          : $.send(
              ToastProvider,
              placement.unfinished(
                `${placementVerb(change)} ${$.props.repository.label}`,
                layoutProblem(error),
              ),
            ),
    },
    view: (h, { open, pending, error, placementError }) => {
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

      return Menu(h, {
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
                Message.Opened({ dialog: { action: "Pull", repository: repository.key } }),
                { busy, disabled: !canPull(fleet, scope) },
              ),
              MenuItem(
                h,
                FolderDown,
                "Clone to another machine",
                Message.Opened({ dialog: { action: "Clone", repository: repository.key } }),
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
                      action: "Create",
                      repository: repository.key,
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
      });
    },
  })
  .pipe(Component.provide(PlaceRepository.layer), Component.provide(StartBatch.layer));
