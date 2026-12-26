import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Ellipsis } from "lucide";

import { writeProblem } from "#/rpc/Hub.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { actionButton, moreButtonClass } from "#/ui/MenuItem.ts";
import { notice } from "#/ui/notice.ts";
import { BatchRequest } from "@fleetfrog/protocol/domain/activity";
import { Repository } from "@fleetfrog/protocol/domain/fleet";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { RepositoryGroup, RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

import { ready, submission } from "../actions/ActionForm.ts";
import { actionStart, batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { sectionActions } from "./gridActions.ts";
import { EditGrid, GridEdit, LayoutError, layoutFailure, layoutProblem } from "./gridLayout.ts";
import { GroupAction } from "./gridMessages.ts";
import { batchDialog, BatchDialog } from "./repositoryBatch.ts";
import { RepositoryFleet } from "./repositoryFleet.ts";

const trigger = Html.ref("Section actions", "button");
const focusTrigger = HtmlCommand.focus(trigger, () => Component.noop);
const groupMove = notice("group-move");
const Events = UiSchema.TaggedEnum({ OpenedGroup: { dialog: GroupAction } });

const Props = Schema.Struct({
  fleet: RepositoryFleet,
  group: Schema.NullOr(RepositoryGroup),
  title: Schema.String,
  repositories: Schema.Array(Repository),
  live: Schema.Boolean,
  managing: Schema.Boolean,
  layout: RepositoryLayout,
});

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  ChangedOpen: { open: Schema.Boolean },
  RequestedFetch: { request: BatchRequest },
  Opened: { dialog: BatchDialog, keys: Schema.Array(RepositoryKey) },
  Closed: {},
  OpenedGroup: { dialog: GroupAction },
  ChoseMove: { edit: GridEdit.cases.Place },
  MovedGroup: {},
  FailedMove: { error: LayoutError },
});

const Model = Schema.Struct({
  ...submission,
  open: Schema.Boolean,
  dialog: Schema.NullOr(BatchDialog),
  chosen: Schema.Array(RepositoryKey),
  moveError: Schema.NullOr(Schema.String),
});

export const SectionActions = Html.component({
  name: "SectionActions",
  props: Props,
  model: Model,
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  events: Events,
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
      RequestedFetch: ($, { request }) =>
        $.model.pending
          ? $.model
          : $.evolve({ pending: true, error: null, moveError: null })
              .send(ToastProvider, actionStart.cleared)
              .run(startBatch(request)),
      Started: ($) =>
        $.model.open ? $.evolve({ ...ready, open: false }).run(focusTrigger) : $.evolve(ready),
      FailedToConfirm: ($, { error }) =>
        $.model.open
          ? $.evolve({ pending: false, error })
          : $.evolve({ pending: false }).send(
              ToastProvider,
              actionStart.unfinished("fetch", writeProblem(error)),
            ),
      ChoseMove: ($, { edit }) =>
        $.evolve({ moveError: null, error: null })
          .send(ToastProvider, groupMove.cleared)
          .run(
            EditGrid.make({ edit }).pipe(
              Command.match({
                onFailure: (error) => Message.FailedMove({ error }),
                onSuccess: () => Message.MovedGroup(),
              }),
            ),
          ),
      MovedGroup: ($) => ($.model.open ? $.run(focusTrigger) : $.model),
      FailedMove: ($, { error }) =>
        $.model.open
          ? $.evolve({ moveError: layoutFailure(error) })
          : $.send(
              ToastProvider,
              groupMove.unfinished(`move ${$.props.title}`, layoutProblem(error)),
            ),
    },
    view: (h, { open, dialog, chosen, pending, error, moveError }) => {
      const { fleet, group, title, repositories, live, layout } = h.props;

      const actions = sectionActions(
        h,
        { fleet, layout, live, title, group, repositories },
        {
          onFetch: (request) => Message.RequestedFetch({ request }),
          onBatch: (batch, chosenKeys) => Message.Opened({ dialog: batch, keys: chosenKeys }),
          onPlace: (edit) => Message.ChoseMove({ edit }),
          onOpenGroup: (edited) => Message.OpenedGroup({ dialog: edited }),
        },
      );

      const busy = pending || h.isRunning(EditGrid);

      const batchItems = actions.batch
        ? [
            actionButton(h, actions.batch.fetch, {
              busy,
              progress: pending ? "Starting…" : null,
            }).key("fetch"),
            actionButton(h, actions.batch.pull, { busy }).key("pull"),
            actionButton(h, actions.batch.clone, { busy }).key("clone"),
          ]
        : [];

      const groupItems = actions.group
        ? [
            actionButton(h, actions.group.edit, { busy }).key("edit"),
            actionButton(h, actions.group.up, { busy }).key("up"),
            actionButton(h, actions.group.down, { busy }).key("down"),
            actionButton(h, actions.group.delete, { busy }).key("delete"),
          ]
        : [];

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
                ...batchItems,
                actions.batch && actions.group && h.div.class("my-1 border-t border-line"),
                ...groupItems,
                h.p
                  .attr("role", "status")
                  .class("px-3 text-sm text-danger")
                  .children(moveError ?? error?.message),
              ],
        }),
        dialog !== null &&
          batchDialog(h, {
            dialog,
            fleet,
            title,
            keys: chosen,
            close: () => Message.Closed(),
          }),
      );
    },
  })
  .pipe(Component.provide(EditGrid.layer), Component.provide(StartBatch.layer));
