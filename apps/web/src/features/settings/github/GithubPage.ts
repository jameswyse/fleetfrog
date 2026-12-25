import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub, watchResult } from "#/rpc/Hub.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { save, SaveState } from "#/ui/SaveState.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import {
  GithubOwner,
  GithubStatus,
  IgnoredGithubOwnerChange,
} from "@fleetfrog/protocol/domain/github";

import { disconnectDialog } from "../connections/disconnectDialog.ts";
import { disconnectButton, GithubOwners, tokenButton } from "./GithubOwners.ts";
import { TokenForm } from "./TokenForm.ts";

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
  model: Schema.Struct({ dialog: Schema.NullOr(OwnerDialog), change: SaveState }),
  message: Message,
  queries: { fleet: fleetQuery, github: { query: LiveGithub, args: () => ({}) } },
})
  .make({
    init: () => ({ dialog: null, change: SaveState.Idle() }),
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
        $.model.change._tag === "Saving"
          ? $.model
          : $.evolve({ change: SaveState.Saving() }).run(
              ChangeIgnoredOwners.make(change).pipe(
                Command.map((state) => Message.FinishedIgnoring({ state })),
              ),
            ),
      FinishedIgnoring: ($, { state }) =>
        state._tag === "Failed"
          ? $.evolve({ change: state })
          : $.evolve({ change: state }).run(focusHeading),
      FoundNoButton: ($) => $.run(focusHeading),
      Connected: ($) => $.run(focusHeading),
    },
    view: (h, { dialog, change }) => {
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
          read === null && waitingForHub(h, h.queries.fleet, "settings"),
          read?._tag === "Failed" &&
            h.p
              .attr("role", "alert")
              .class("py-16 text-center text-sm text-danger")
              .children(read.message),
          status !== null &&
            GithubOwners(h, {
              status,
              repositories: currentFleet(h.queries.fleet)?.repositories ?? null,
              change,
              onChangeIgnored: (ignored) => Message.PressedIgnore(ignored),
              onToken: (owner) => Message.RequestedToken({ owner }),
              onDisconnect: (owner) => Message.RequestedDisconnect({ owner }),
            }),
          read?._tag === "Ready" &&
            h.div.attr("hidden", status === null ? undefined : "").children(
              SettingsSection(h, {
                title: "Connect GitHub",
                children: [
                  h.div.class("px-5 py-4").children(
                    TokenForm(h, {
                      key: "first",
                      props: { connected: status !== null, account: null },
                      onEmit: { Saved: () => Message.Connected() },
                    }),
                  ),
                ],
              }),
            ),
          dialog?._tag === "Token" &&
            Dialog(h, {
              key: "token",
              title: replacing
                ? `Replace the token for ${dialog.owner}`
                : `Connect ${dialog.owner}`,
              open: true,
              onClose: Message.ClosedToken({ owner: dialog.owner }),
              content: [
                TokenForm(h, {
                  key: dialog.owner,
                  props: {
                    connected: replacing,
                    account: dialog.owner,
                  },
                  onEmit: { Saved: () => Message.ClosedToken({ owner: dialog.owner }) },
                }),
              ],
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
