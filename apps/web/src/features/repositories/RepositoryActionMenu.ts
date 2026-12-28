import { Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Check, Ellipsis } from "lucide";

import { writeProblem } from "#/rpc/Hub.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { actionButton, MenuItem, moreButtonClass } from "#/ui/MenuItem.ts";
import { notice } from "#/ui/notice.ts";
import { Repository } from "@fleetfrog/protocol/domain/fleet";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { RepositoryGroupId } from "@fleetfrog/protocol/domain/repositoryLayout";

import { ready, submission } from "../actions/ActionForm.ts";
import { actionStart, batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { repositoryActions } from "./gridActions.ts";
import { EditGrid, LayoutError, layoutFailure, layoutProblem, Placement } from "./gridLayout.ts";
import { gridAliases, rowLayout } from "./renamedRepositories.ts";
import { rowScope } from "./repositoryBatch.ts";
import { RepositoryFleet } from "./repositoryFleet.ts";
import { groupOf } from "./repositoryLayout.ts";
import { CurrentLayout } from "./RepositoryLayoutService.ts";

const trigger = Html.ref("Repository actions", "button");
const focusTrigger = HtmlCommand.focus(trigger, () => Component.noop);
const placement = notice("repository-placement");

export const RepositoryTarget = Schema.Struct({
  fleet: RepositoryFleet,
  repository: Repository,
  cloneFrom: Schema.optionalKey(RepositoryKey),
});

function placementVerb(edit: typeof Placement.Type) {
  if (edit._tag === "Move") {
    return "move";
  }

  if (edit._tag === "Hide") {
    return edit.hidden ? "hide" : "unhide";
  }

  return edit.pinned ? "pin" : "unpin";
}

export const RepositoryDialog = Schema.Union([
  Schema.Struct({ action: Schema.Literals(["Pull", "Clone"]), repository: RepositoryKey }),
  Schema.Struct({
    action: Schema.Literal("Create"),
    repository: RepositoryKey,
    id: RepositoryGroupId,
  }),
]);

export const newGroupWith = (repository: RepositoryKey): typeof RepositoryDialog.Type => ({
  action: "Create",
  repository,
  id: RepositoryGroupId.make(SecureRandom.uuidV4Unsafe()),
});

const Events = UiSchema.TaggedEnum({ Opened: { dialog: RepositoryDialog } });

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  ChangedOpen: { open: Schema.Boolean },
  RequestedFetch: {},
  Opened: { dialog: RepositoryDialog },
  RequestedGroup: {},
  Closed: {},
  ChosePlacement: { edit: Placement },
  FailedPlacement: { edit: Placement, error: LayoutError },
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
      RequestedGroup: ($) =>
        $.evolve({ open: false }).emit(
          Events.Opened({ dialog: newGroupWith($.props.repository.key) }),
        ),
      Closed: ($) => $.run(focusTrigger),
      RequestedFetch: ($) =>
        $.model.pending
          ? $.model
          : $.evolve({ pending: true, error: null, placementError: null })
              .send(ToastProvider, actionStart.cleared)
              .run(
                startBatch({
                  _tag: "Fetch",
                  scope: rowScope($.props.repository),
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
      ChosePlacement: ($, { edit }) =>
        $.evolve({ error: null, placementError: null })
          .send(ToastProvider, placement.cleared)
          .run(
            EditGrid.make({ edit, ...gridAliases([$.props.repository]) }).pipe(
              Command.match({
                onFailure: (error) => Message.FailedPlacement({ edit, error }),
                onSuccess: () => Message.ChangedOpen({ open: false }),
              }),
            ),
          ),
      FailedPlacement: ($, { edit, error }) =>
        $.model.open
          ? $.evolve({ placementError: layoutFailure(error) })
          : $.send(
              ToastProvider,
              placement.unfinished(
                `${placementVerb(edit)} ${$.props.repository.label}`,
                layoutProblem(error),
              ),
            ),
    },
    view: (h, { open, pending, error, placementError }) => {
      const { fleet, repository } = h.props;

      const layout =
        open && AsyncResult.isSuccess(h.queries.layout)
          ? rowLayout(h.queries.layout.value, [repository])
          : null;

      const busy = pending || h.isRunning(EditGrid);
      const current = layout && groupOf(layout, repository);
      const { key } = repository;

      const actions =
        open &&
        repositoryActions(
          h,
          { fleet, repository, layout },
          {
            onFetch: Message.RequestedFetch(),
            onPull: Message.Opened({ dialog: { action: "Pull", repository: key } }),
            onClone: Message.Opened({
              dialog: { action: "Clone", repository: h.props.cloneFrom ?? key },
            }),
            onCreateGroup: Message.RequestedGroup(),
            onPlace: (edit) => Message.ChosePlacement({ edit }),
          },
        );

      return Menu(h, {
        key: "actions",
        label: `Actions for ${repository.label}`,
        open,
        triggerRef: trigger,
        initialFocus: false,
        onOpenChange: (next) => Message.ChangedOpen({ open: next }),
        triggerClass: moreButtonClass,
        trigger: [Icon(h, Ellipsis)],
        content: !actions
          ? []
          : [
              actionButton(h, actions.fetch, { busy, progress: pending ? "Starting…" : null }),
              actionButton(h, actions.pull, { busy }),
              actionButton(h, actions.clone, { busy }),
              h.div.class("my-1 border-t border-line"),
              actionButton(h, actions.pin, { busy }),
              actionButton(h, actions.visibility, { busy }),
              h.div.class("my-1 border-t border-line"),
              h.p.class("px-3 pt-1 pb-0.5 text-xs font-medium text-ink-muted").children("Group"),
              h.div
                .class("max-h-56 overflow-auto overscroll-contain")
                .children(
                  layout !== null &&
                    layout.groups.length > 0 &&
                    [...layout.groups, { id: null, name: "No group" }].map(({ id, name }) =>
                      MenuItem(
                        h,
                        Check,
                        name,
                        Message.ChosePlacement({ edit: { _tag: "Move", key, groupId: id } }),
                        { pressed: id === (current?.id ?? null), busy },
                      ).key(id ?? "none"),
                    ),
                ),
              actionButton(h, actions.createGroup, { busy }),
              h.p
                .attr("role", "status")
                .class("px-3 text-sm text-danger")
                .children(error?.message ?? placementError),
            ],
      });
    },
  })
  .pipe(Component.provide(EditGrid.layer), Component.provide(StartBatch.layer));
