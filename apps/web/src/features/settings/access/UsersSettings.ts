import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Ellipsis, KeyRound, Pencil, Plus, Trash2 } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { fleetQuery } from "#/rpc/fleetQuery.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { Avatar } from "#/ui/Avatar.ts";
import { Button } from "#/ui/Button.ts";
import { Chip } from "#/ui/Chip.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { SettingsSection } from "../SettingsSection.ts";
import { LiveAuth, LiveUsers } from "./liveAccess.ts";
import { UserAction, UserDialog } from "./UserDialog.ts";

const actions = Html.ref("UserActions", "button");
const add = Html.ref("AddUser", "button");

const Message = UiSchema.TaggedEnum({
  ChangedMenu: { userId: Schema.NullOr(UserId) },
  RequestedAction: { action: UserAction },
  ClosedDialog: { deleted: Schema.Boolean },
  LostTrigger: {},
});

export const UsersSettings = Html.component({
  name: "UsersSettings",
  props: Schema.Struct({ route: AppRoute.subset(["Users"]) }),
  model: Schema.Struct({ menu: Schema.NullOr(UserId), action: Schema.NullOr(UserAction) }),
  message: Message,
  queries: {
    fleet: fleetQuery,
    session: { query: CurrentSession, args: () => ({}) },
    auth: { query: LiveAuth, args: () => ({}) },
    users: { query: LiveUsers, args: () => ({}) },
  },
})
  .make({
    init: () => ({ menu: null, action: null }),
    update: {
      ChangedMenu: ($, { userId }) => $.evolve({ menu: userId }),
      RequestedAction: (_, { action }) => ({ action, menu: null }),
      ClosedDialog: ($, { deleted }) => {
        const { action } = $.model;
        const closed = $.evolve({ action: null });

        if (deleted) {
          return closed.run(HtmlCommand.focus(add, () => Component.noop));
        }

        return action !== null && "user" in action && action.user !== null
          ? closed.run(
              HtmlCommand.focus(actions.at(action.user.id), ({ found }) =>
                found ? Component.noop : Message.LostTrigger(),
              ),
            )
          : closed;
      },
      LostTrigger: ($) => $.run(HtmlCommand.focus(add, () => Component.noop)),
    },
    view: (h, model) => {
      const { session, users, auth } = h.queries;
      const current = AsyncResult.isSuccess(session) ? session.value : null;
      const signedIn = current?._tag === "SignedIn" ? current : null;

      const settings =
        AsyncResult.isSuccess(auth) && auth.value._tag === "Ready" ? auth.value.value : null;

      const roleFromGroup = settings?.provider ? (settings.oidc?.adminGroup ?? null) : null;
      const list = AsyncResult.isSuccess(users) ? users.value : null;
      const selected = model.action;

      const editedUser =
        selected?._tag === "Edit" && list?._tag === "Ready"
          ? list.value.find((user) => user.id === selected.user.id)
          : undefined;

      const addUser = {
        _tag: "Add",
        passwordsOn: settings !== null && settings.passwords && !settings.overridden,
      } as const;

      const action =
        selected?._tag === "Add"
          ? addUser
          : selected?._tag === "Edit" && editedUser && settings
            ? { ...selected, user: editedUser, roleFromGroup }
            : selected;

      const unavailable =
        (selected?._tag === "Add" && !settings) ||
        (selected?._tag === "Edit" && (!editedUser || !settings));

      const request = (next: typeof UserAction.Type) => Message.RequestedAction({ action: next });
      const muted = "py-16 text-center text-sm text-ink-muted";

      return SidebarPage(h, {
        title: "Users",
        parents: [{ label: "Authentication", href: AppRoute.Authentication.href() }],
        action: Button(h, {
          tone: "primary",
          onPress: request(addUser),
        })
          .ref(add)
          .children(Icon(h, Plus), "Add user"),
        content: [
          current?._tag === "Open" &&
            h.p
              .class("rounded-xl border border-line bg-surface px-5 py-4 text-sm text-ink-muted")
              .children("Turn on sign-in under Authentication to use these accounts."),
          list === null && waitingForHub(h, h.queries.fleet, "settings"),
          list?._tag === "Failed" &&
            h.p
              .attr("role", "alert")
              .class("py-16 text-center text-sm text-danger")
              .children(list.message),
          list?._tag === "Ready" &&
            (list.value.length === 0
              ? h.p
                  .class(muted)
                  .children("No users yet. Turning on password sign-in creates your account.")
              : SettingsSection(h, {
                  title: plural(list.value.length, "user", "users"),
                  children: [
                    h.ul.class("divide-y divide-line").children(
                      list.value.map((user) => {
                        const isMe = user.id === signedIn?.user.id;

                        return h.li
                          .key(user.id)
                          .class("flex items-center gap-4 px-5 py-3")
                          .children(
                            Avatar(h, { key: user.id, props: { ...user, size: 36 } }),
                            h.div
                              .class("flex min-w-0 flex-1 flex-wrap items-center gap-x-4")
                              .children(
                                h.div
                                  .class("min-w-0 flex-1 basis-56")
                                  .children(
                                    h.p
                                      .class("flex items-center gap-2 text-sm font-medium")
                                      .children(
                                        h.span.class("truncate").children(user.displayName),
                                        isMe && Chip(h, "neutral").children("You"),
                                        user.role === "admin" &&
                                          Chip(h, "neutral").children("Admin"),
                                      ),
                                    h.p
                                      .attr("data-personal", "")
                                      .class("truncate text-sm text-ink-muted")
                                      .children(user.email),
                                  ),
                                h.p.class("text-sm text-ink-muted").children(
                                  user.lastSignedInAt === null ? "Never signed in" : "Signed in ",
                                  user.lastSignedInAt !== null &&
                                    RelativeTime(h, {
                                      key: user.id,
                                      props: { at: user.lastSignedInAt },
                                    }),
                                ),
                              ),
                            Menu(h, {
                              key: user.id,
                              label: "Actions for " + user.displayName,
                              open: model.menu === user.id,
                              initialFocus: false,
                              triggerRef: actions.at(user.id),
                              onOpenChange: (open) =>
                                Message.ChangedMenu({ userId: open ? user.id : null }),
                              trigger: [Icon(h, Ellipsis)],
                              triggerClass:
                                "-me-2 grid size-8 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink",
                              content: [
                                h.button
                                  .attr("type", "button")
                                  .class(menuItemClass)
                                  .on("click", request({ _tag: "Edit", user, isMe, roleFromGroup }))
                                  .children(Icon(h, Pencil, "text-ink-muted"), "Edit…"),
                                h.button
                                  .attr("type", "button")
                                  .class(menuItemClass)
                                  .on("click", request({ _tag: "Password", user }))
                                  .children(
                                    Icon(h, KeyRound, "text-ink-muted"),
                                    user.hasPassword ? "Set a new password…" : "Set a password…",
                                  ),
                                !isMe &&
                                  h.button
                                    .attr("type", "button")
                                    .class(menuItemClass + " text-danger")
                                    .on("click", request({ _tag: "Delete", user }))
                                    .children(Icon(h, Trash2, "text-ink-muted"), "Delete…"),
                              ],
                            }),
                          );
                      }),
                    ),
                  ],
                })),
          action !== null &&
            UserDialog(h, {
              key: "edit",
              props: { action, unavailable },
              onEmit: { Closed: ({ deleted }) => Message.ClosedDialog({ deleted }) },
            }),
        ],
      });
    },
  })
  .pipe(Component.provide([LiveUsers.layer, LiveAuth.layer]));
