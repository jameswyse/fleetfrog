import { Effect, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Settings2, ArrowUpRight, ChevronDown, UserRound, LogOut, Trash2 } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { WriteProblem } from "#/rpc/lateFailures.ts";
import { Avatar } from "#/ui/Avatar.ts";
import { releaseNotes } from "#/ui/guideLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";
import { notice } from "#/ui/notice.ts";
import { saveFailure, saveProblem } from "#/ui/SaveState.ts";
import { buildName } from "@fleetfrog/protocol/domain/buildName";
import { ColorScheme } from "@fleetfrog/protocol/domain/preferences";
import { User } from "@fleetfrog/protocol/domain/user";

import { PreferencesService } from "../preferences/PreferencesService.ts";
import { ThemePicker } from "../preferences/ThemePicker.ts";
import { UpdateCheck } from "../updateCheck/UpdateCheck.ts";
import {
  DraftAnswer,
  DraftQuestion,
  draftQuestion,
  focusQuestion,
  SignOut,
  SignOutOutcome,
} from "./SignOut.ts";

const Message = UiSchema.TaggedEnum({
  ChangedMenu: { open: Schema.Boolean },
  SelectedTheme: { colorScheme: ColorScheme },
  RequestedSignOut: {},
  AnsweredDrafts: { answer: DraftAnswer },
  FinishedSignOut: { outcome: SignOutOutcome },
  SavedTheme: {},
  FailedTheme: { error: Schema.String, problem: WriteProblem },
});

const theme = notice("theme");
const signOutNotice = notice("sign-out");
const signOutFailure = "Couldn't confirm sign-out. Try again.";
const notifySignOutFailure = signOutNotice.failed(signOutFailure);

const signOutButton = Html.ref("Sign out", "button");

const signOut = (args: Parameters<typeof SignOut.make>[0]) =>
  Command.map(SignOut.make(args), (outcome) => Message.FinishedSignOut({ outcome }));

const showSignOutAlert = Mount.make("ShowSignOutAlert", {}, (alert: HTMLElement) =>
  Effect.sync(() => {
    alert.scrollIntoView({ block: "nearest" });
    alert
      .closest('[role="dialog"]')
      ?.querySelector(":focus-visible")
      ?.scrollIntoView({ block: "nearest" });

    return Component.noop;
  }),
);

class SaveTheme extends Command.Service<SaveTheme>()("web/SaveTheme", {
  args: { colorScheme: ColorScheme },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      PreferencesService,
      (s) => (change) =>
        s.change(change).pipe(
          Effect.match({
            onFailure: (error) =>
              Message.FailedTheme({
                error: saveFailure(error).message,
                problem: saveProblem(error),
              }),
            onSuccess: () => Message.SavedTheme(),
          }),
        ),
    ),
  );
}

const signOutLabels = {
  Idle: "Sign out",
  Pending: "Signing out…",
  Failed: "Retry sign-out",
  Notified: "Retry sign-out",
};

export const UserMenu = Html.component({
  name: "UserMenu",
  props: Schema.Struct({
    user: Schema.NullOr(User),
    colorScheme: ColorScheme,
    version: Schema.NullOr(Schema.String),
    commit: Schema.NullOr(Schema.String),
    newerVersion: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    error: Schema.String,
    signOut: Schema.Literals(["Idle", "Pending", "Failed", "Notified"]),
    question: Schema.NullOr(DraftQuestion),
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
})
  .make({
    init: () => ({ open: false, error: "", signOut: "Idle", question: null }),
    update: {
      ChangedMenu: ($, { open }) => {
        if (!open && $.model.signOut === "Failed") {
          return $.evolve({ open, signOut: "Notified" }).send(ToastProvider, notifySignOutFailure);
        }

        if (!open) {
          return $.evolve({ open });
        }

        return $.model.signOut === "Notified"
          ? $.evolve({ open, question: null }).send(ToastProvider, signOutNotice.cleared)
          : $.evolve({ open, question: null });
      },
      SelectedTheme: ($, { colorScheme }) =>
        $.evolve({ error: "" })
          .send(ToastProvider, theme.cleared)
          .run(SaveTheme.make({ colorScheme })),
      RequestedSignOut: ($) =>
        $.props.user === null || $.model.signOut === "Pending"
          ? $.model
          : $.evolve({ signOut: "Pending" }).run(
              signOut({ owner: $.props.user.id, answer: null, known: [] }),
            ),
      AnsweredDrafts: ($, { answer }) => {
        const { user } = $.props;
        const { question } = $.model;

        return user === null || question === null || $.model.signOut === "Pending"
          ? $.model
          : $.evolve({
              signOut: "Pending",
              question: { ...question, answer },
            }).run(signOut({ owner: user.id, answer, known: question.drafts }));
      },
      FinishedSignOut: ($, { outcome }) =>
        SignOutOutcome.match(outcome, {
          SignedOut: () => $.evolve({ open: false }),
          FoundDrafts: ({ drafts }) =>
            $.evolve({
              signOut: "Idle",
              question: { drafts, answer: null, failed: false },
            }).run(focusQuestion),
          KeptDrafts: ({ drafts }) =>
            $.evolve({ signOut: "Idle", question: { drafts, answer: null, failed: true } }).run(
              focusQuestion,
            ),
          Unconfirmed: () => {
            if (!$.model.open) {
              return $.evolve({ signOut: "Notified" }).send(ToastProvider, notifySignOutFailure);
            }

            return $.evolve({ signOut: "Failed", question: null }).run(
              HtmlCommand.focus(signOutButton, () => Component.noop),
            );
          },
        }),
      FailedTheme: ($, { error, problem }) =>
        $.model.open
          ? $.evolve({ error })
          : $.send(ToastProvider, theme.unfinished("save your theme", problem)),
      SavedTheme: ($) => $.model,
    },
    view: (h, model) => {
      const { user, colorScheme, version, commit, newerVersion } = h.props;
      const close = Message.ChangedMenu({ open: false });

      const alert = h.p
        .attr("role", "alert")
        .class("px-3 pt-1 pb-2 text-xs text-danger empty:hidden");

      return Menu(h, {
        key: "account",
        label: user ? "Account menu for " + user.displayName : "Preferences",
        open: model.open,
        onOpenChange: (open) => Message.ChangedMenu({ open }),
        triggerClass: user
          ? "-me-2 flex min-h-10 shrink-0 items-center gap-2 rounded-full py-1 ps-1 pe-2.5 text-sm max-xs:pe-1 hover:bg-surface-raised"
          : "-me-2 grid size-10 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-surface-raised hover:text-ink",
        trigger: user
          ? [
              Avatar(h, { key: "trigger", props: { ...user, size: 28 } }),
              h.span
                .class("hidden max-w-40 truncate @min-[88rem]/page:inline")
                .children(user.displayName),
              Icon(h, ChevronDown, "text-ink-muted max-xs:hidden md:max-lg:hidden"),
            ]
          : [Icon(h, Settings2)],
        content: model.question
          ? [
              draftQuestion(h, model.question, {
                className: "px-3 pt-3 pb-1",
                onAnswer: (answer) => Message.AnsweredDrafts({ answer }),
                onStay: close,
              }),
            ]
          : [
              user &&
                h.div
                  .class("flex items-center gap-3 px-3 pt-2 pb-3")
                  .children(
                    Avatar(h, { key: "profile", props: { ...user, size: 40 } }),
                    h.div
                      .class("min-w-0")
                      .children(
                        h.p.class("truncate text-sm font-medium").children(user.displayName),
                        h.p
                          .attr("data-personal", "")
                          .class("truncate text-xs text-ink-muted")
                          .children(user.email),
                      ),
                  ),
              h.div.class(user ? "border-t border-line py-1" : "pb-1").children(
                h.div.class("px-3 py-2").children(
                  h.p
                    .attr("id", "theme-label")
                    .class("mb-1.5 text-xs text-ink-muted")
                    .children("Theme"),
                  ThemePicker(h, {
                    labelledBy: "theme-label",
                    colorScheme,
                    onPick: (value) => Message.SelectedTheme({ colorScheme: value }),
                  }),
                  h.p
                    .attr("role", "alert")
                    .class("text-sm text-danger empty:hidden")
                    .children(model.error),
                ),
              ),
              h.div.class("border-t border-line pt-1").children(
                h.a
                  .attr("href", AppRoute.Account.href())
                  .on("click", close)
                  .class(menuItemClass)
                  .children(
                    Icon(h, user ? UserRound : Settings2, "text-ink-muted"),
                    user ? "Profile" : "Appearance",
                  ),
                h.a
                  .attr("href", AppRoute.Trash.href())
                  .on("click", close)
                  .class(menuItemClass)
                  .children(Icon(h, Trash2, "text-ink-muted"), "Trash"),
                user &&
                  h.button
                    .ref(signOutButton)
                    .attrs({
                      type: "button",
                      "aria-disabled": model.signOut === "Pending" ? "true" : undefined,
                    })
                    .class(menuItemClass)
                    .on("click", Message.RequestedSignOut())
                    .children(Icon(h, LogOut, "text-ink-muted"), signOutLabels[model.signOut]),
                (model.signOut === "Failed" ? alert.onMount(showSignOutAlert()) : alert).children(
                  model.signOut === "Failed" || model.signOut === "Notified" ? signOutFailure : "",
                ),
              ),
              version &&
                h.div.class("mt-1 border-t border-line pt-1").children(
                  h.a
                    .attrs({
                      href: releaseNotes(version),
                      target: "_blank",
                      rel: "noreferrer",
                    })
                    .on("click", close)
                    .class(
                      "flex items-center justify-between gap-2.5 rounded px-3 py-1.5 text-xs text-ink-muted hover:bg-surface-raised hover:text-ink",
                    )
                    .children(
                      "FleetFrog " + buildName(version, commit),
                      Icon(h, ArrowUpRight, "size-3.5"),
                      h.span.class("sr-only").children(" (opens in a new tab)"),
                    ),
                  user?.role !== "user" &&
                    UpdateCheck(h, { key: "updates", props: { newerVersion, place: "Menu" } }),
                ),
            ],
      });
    },
  })
  .pipe(Component.provide([SignOut.layer, SaveTheme.layer]));
