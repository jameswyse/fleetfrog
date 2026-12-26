import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { Hub, watchResult } from "#/rpc/Hub.ts";
import { notice } from "#/ui/notice.ts";
import { save, SaveState } from "#/ui/SaveState.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import {
  GithubOwner,
  GithubStatus,
  IgnoredGithubOwnerChange,
} from "@fleetfrog/protocol/domain/github";

import { disconnectDialog } from "../connections/disconnectDialog.ts";
import { unreadSettings } from "../unreadSettings.ts";
import { disconnectButton, GithubOwners, tokenButton } from "./GithubOwners.ts";
import { githubPermissions, TokenForm } from "./TokenForm.ts";

class LiveGithub extends Query.StreamService<LiveGithub>()("web/LiveGithub", {
  args: {},
  success: watchResult(Schema.NullOr(GithubStatus)),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => hub.watch((client) => client.WatchGithub())),
  );
}

class ChangeIgnoredOwners extends Command.Service<ChangeIgnoredOwners>()(
  "web/ChangeIgnoredGithubOwners",
  { args: IgnoredGithubOwnerChange.fields, success: SaveState },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (change) => save(hub.write((client) => client.ChangeIgnoredGithubOwners(change))),
    ),
  );
}

const DisconnectOwner = disconnectDialog({
  service: "GitHub",
  consequence:
    "The hub forgets this token and the pull requests it read. Machines signed in to the GitHub CLI still find pull requests for their branches. To stop the token working everywhere, delete it on GitHub too.",
  disconnect: (client, owner) => client.DisconnectGithub({ owner: GithubOwner.make(owner) }),
});

const ignoredChange = notice("ignored-github-owners");
const heading = Html.ref("GithubHeading", "h1");

const Message = UiSchema.TaggedEnum({
  RequestedToken: { owner: GithubOwner },
  RequestedDisconnect: { owner: GithubOwner },
  ClosedToken: { owner: GithubOwner },
  ClosedDisconnect: { owner: GithubOwner, disconnected: Schema.Boolean },
  PressedIgnore: IgnoredGithubOwnerChange.fields,
  FinishedIgnoring: { state: SaveState },
  FoundNoButton: {},
  Connected: {},
});

const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

const focusButton = (button: typeof tokenButton) =>
  HtmlCommand.focus(button, ({ found }) => (found ? Component.noop : Message.FoundNoButton()));

const OwnerDialog = Schema.TaggedUnion({
  Token: { owner: GithubOwner },
  Disconnect: { owner: GithubOwner },
});

export const GithubPage = Html.component({
  name: "GithubPage",
  props: Schema.Struct({}),
  model: Schema.Struct({ dialog: Schema.NullOr(OwnerDialog), saving: Schema.Boolean }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: { fleet: repositoryQuery, github: { query: LiveGithub, args: () => ({}) } },
})
  .make({
    init: () => ({ dialog: null, saving: false }),
    update: {
      RequestedToken: ($, { owner }) => $.evolve({ dialog: { _tag: "Token", owner } }),
      RequestedDisconnect: ($, { owner }) => $.evolve({ dialog: { _tag: "Disconnect", owner } }),
      ClosedToken: ($, { owner }) =>
        $.evolve({ dialog: null }).run(focusButton(tokenButton.at(owner))),
      ClosedDisconnect: ($, { owner, disconnected }) =>
        $.evolve({ dialog: null }).run(
          disconnected ? focusHeading : focusButton(disconnectButton.at(owner)),
        ),
      PressedIgnore: ($, change) =>
        $.model.saving
          ? $.model
          : $.evolve({ saving: true })
              .send(ToastProvider, ignoredChange.cleared)
              .run(
                ChangeIgnoredOwners.make(change).pipe(
                  Command.map((state) => Message.FinishedIgnoring({ state })),
                ),
              ),
      FinishedIgnoring: ($, { state }) =>
        state._tag === "Failed"
          ? $.evolve({ saving: false }).send(ToastProvider, ignoredChange.failed(state.message))
          : $.evolve({ saving: false }).run(focusHeading),
      FoundNoButton: ($) => $.run(focusHeading),
      Connected: ($) => $.run(focusHeading),
    },
    view: (h, { dialog, saving }) => {
      const github = h.queries.github;
      const read = AsyncResult.isSuccess(github) ? github.value : null;
      const status = read?._tag === "Ready" ? read.value : null;

      const replacing =
        status?.owners.some(({ owner, token }) => owner === dialog?.owner && token !== null) ??
        false;

      return SidebarPage(h, {
        title: "GitHub",
        heading,
        content: [
          unreadSettings(h, read, h.queries.fleet),
          status !== null &&
            GithubOwners(h, {
              status,
              repositories: currentFleet(h.queries.fleet)?.repositories ?? null,
              saving,
              onChangeIgnored: (ignored) => Message.PressedIgnore(ignored),
              onToken: (owner) => Message.RequestedToken({ owner }),
              onDisconnect: (owner) => Message.RequestedDisconnect({ owner }),
            }),
          read?._tag === "Ready" &&
            h.div.attr("hidden", status === null ? undefined : "").children(
              SettingsSection(h, {
                title: "Connect GitHub",
                children: [
                  h.div.class("px-5 py-4 max-xs:px-3").children(
                    TokenForm(h, {
                      key: "first",
                      props: {
                        connected: status !== null,
                        account: null,
                        dialog: null,
                        permissions: githubPermissions("personal"),
                      },
                      onEmit: { Done: () => Message.Connected() },
                    }),
                  ),
                ],
              }),
            ),
          dialog?._tag === "Token" &&
            TokenForm(h, {
              key: `token ${dialog.owner}`,
              props: {
                connected: replacing,
                account: dialog.owner,
                permissions: githubPermissions(
                  status?.owners.some(
                    ({ token }) => token?.login.toLowerCase() === dialog.owner.toLowerCase(),
                  )
                    ? "personal"
                    : replacing
                      ? "organisation"
                      : "unknown",
                ),
                dialog: replacing
                  ? `Replace the token for ${dialog.owner}`
                  : `Connect ${dialog.owner}`,
              },
              onEmit: { Done: () => Message.ClosedToken({ owner: dialog.owner }) },
            }),
          dialog?._tag === "Disconnect" &&
            DisconnectOwner(h, {
              key: dialog.owner,
              props: { name: dialog.owner },
              onEmit: {
                Closed: ({ disconnected }) =>
                  Message.ClosedDisconnect({ owner: dialog.owner, disconnected }),
              },
            }),
        ],
      });
    },
  })
  .pipe(Component.provide([LiveGithub.layer, ChangeIgnoredOwners.layer]));
