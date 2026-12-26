import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ArrowDownToLine, CloudDownload, Ellipsis, FolderDown, FolderGit2 } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import { notice } from "#/ui/notice.ts";
import { plural } from "#/ui/plural.ts";
import { Repository } from "@fleetfrog/protocol/domain/fleet";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { canFetch, canPull } from "../../actions/actionAvailability.ts";
import { batchResults, StartBatch, startBatch } from "../../actions/StartBatch.ts";
import {
  batchDialog,
  BatchDialog,
  canCloneAny,
  repositoriesScope,
} from "../../repositories/repositoryBatch.ts";
import { RepositoryFleet } from "../../repositories/repositoryFleet.ts";

const more = Html.ref("More repo actions", "button");

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  RequestedFetch: {},
  ChangedMenu: { open: Schema.Boolean },
  Opened: { dialog: BatchDialog },
  Closed: {},
});

const named = (label: string) => ({ "aria-label": label, title: label });

const fetchStart = notice("project-fetch");

export const RepositoryBatchActions = Html.component({
  name: "RepositoryBatchActions",
  props: Schema.Struct({
    fleet: RepositoryFleet,
    live: Schema.Boolean,
    title: Schema.String,
    repositories: Schema.Array(Repository),
  }),
  model: Schema.Struct({
    pending: Schema.Boolean,
    open: Schema.Boolean,
    dialog: Schema.NullOr(BatchDialog),
    chosen: Schema.Array(RepositoryKey),
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
})
  .make({
    init: () => ({ pending: false, open: false, dialog: null, chosen: [] }),
    update: {
      ChangedMenu: ($, { open }) => $.evolve({ open }),
      Opened: ($, { dialog }) =>
        $.evolve({
          open: false,
          dialog,
          chosen: $.props.repositories.map(({ key }) => key),
        }),
      Closed: ($) => {
        const next = $.evolve({ dialog: null, chosen: [] });

        return $.model.dialog === "Clone"
          ? next.run(HtmlCommand.focus(more, () => Component.noop))
          : next;
      },
      RequestedFetch: ($) => {
        const scope = repositoriesScope(
          $.props.title,
          $.props.repositories.map(({ key }) => key),
        );

        return $.model.pending || scope === null
          ? $.model
          : $.evolve({ pending: true })
              .send(ToastProvider, fetchStart.cleared)
              .run(startBatch({ _tag: "Fetch", scope }));
      },
      Started: ($) => $.evolve({ pending: false }),
      FailedToConfirm: ($, { error }) =>
        $.evolve({ pending: false }).send(ToastProvider, fetchStart.failed(error.message)),
    },
    view: (h, { open, dialog, chosen, pending }) => {
      const { fleet, live, title, repositories } = h.props;

      const scope = repositoriesScope(
        title,
        repositories.map(({ key }) => key),
      );

      const count = plural(repositories.length, "repo", "repos");

      return h.div
        .class("ms-auto flex flex-wrap items-center justify-end gap-2 @max-[36rem]:flex-1")
        .children(
          Button(h, {
            className:
              "@max-[36rem]:flex-1 @max-[26rem]:min-h-11 @max-[26rem]:px-1 @max-[26rem]:min-w-11",
            disabled: !live || !canFetch(fleet, repositories),
            focusableWhenDisabled: true,
            onPress: Message.RequestedFetch(),
          })
            .attrs(pending ? {} : named(`Fetch ${count}`))
            .children(
              Icon(h, CloudDownload, "size-4 text-ink-muted @min-[21rem]:@max-[26rem]:hidden"),
              h.span.class("@max-[21rem]:sr-only").children(pending ? "Starting…" : "Fetch"),
            ),
          Button(h, {
            className:
              "@max-[36rem]:flex-1 @max-[26rem]:min-h-11 @max-[26rem]:px-1 @max-[26rem]:min-w-11",
            disabled: !live || scope === null || !canPull(fleet, scope),
            onPress: Message.Opened({ dialog: "Pull" }),
          })
            .attrs(named(`Pull ${count}…`))
            .children(
              Icon(h, ArrowDownToLine, "size-4 text-ink-muted @min-[21rem]:@max-[26rem]:hidden"),
              h.span.class("@max-[21rem]:sr-only").children("Pull…"),
            ),
          Menu(h, {
            key: "more",
            label: "More repo actions",
            open,
            triggerRef: more,
            initialFocus: false,
            onOpenChange: (next) => Message.ChangedMenu({ open: next }),
            triggerClass:
              "grid size-9 @max-[26rem]:size-11 shrink-0 place-items-center rounded-md border border-line bg-surface hover:bg-surface-raised",
            trigger: [Icon(h, Ellipsis, "size-4")],
            content: !open
              ? []
              : [
                  MenuItem(
                    h,
                    FolderDown,
                    `Clone ${count} to a machine…`,
                    Message.Opened({ dialog: "Clone" }),
                    { disabled: !live || !canCloneAny(fleet, repositories) },
                  ).key("clone"),
                  h.a
                    .key("repos")
                    .attr("href", AppRoute.Repositories.href())
                    .class(menuItemClass)
                    .children(Icon(h, FolderGit2, "text-ink-muted"), "Open Repos"),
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
  .pipe(Component.provide(StartBatch.layer));
