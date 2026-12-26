import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub, watchResult } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow } from "#/ui/SettingsSection.ts";
import { GithubProfile } from "@fleetfrog/protocol/dashboard/rpcs";
import { GithubToken } from "@fleetfrog/protocol/domain/github";

import { connectionForm } from "../settings/connections/connectionForm.ts";

const { Form: LinkAccount } = connectionForm({
  service: "GithubIdentity",
  secret: GithubToken,
  label: "Token",
  placeholder: "github_pat_…",
  invalid: "Enter a fine-grained token. It starts with github_pat_.",
  explain: () => [
    "Use a token with public read-only access to identify your GitHub account. FleetFrog keeps your account ID and login and discards the token. You can revoke it after linking.",
  ],
  create: () => ({
    text: "Create a token on GitHub",
    href: "https://github.com/settings/personal-access-tokens/new?name=FleetFrog+identity&expires_in=1",
  }),
  connect: (client, token) => client.LinkGithub({ token }),
});

class UnlinkAccount extends Command.Service<UnlinkAccount>()("web/UnlinkGithub", {
  args: {},
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => save(hub.write((client) => client.LinkGithub({ token: null })))),
  );
}

class GithubLogin extends Query.StreamService<GithubLogin>()("web/GithubLogin", {
  args: { owner: Schema.String },
  success: watchResult(GithubProfile),
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ owner }) =>
          hub.watch((client) =>
            client.WatchGithubLogin(undefined, { headers: { "x-fleetfrog-owner": owner } }),
          ),
    ),
  );
}

const Message = UiSchema.TaggedEnum({
  Link: { open: Schema.Boolean },
  Unlink: {},
  Unlinked: { state: SaveState },
});

export const GithubIdentity = Html.component({
  name: "GithubIdentity",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Struct({ linking: Schema.Boolean, state: SaveState }),
  message: Message,
  queries: { login: { query: GithubLogin, args: ({ props }) => props } },
})
  .make({
    init: () => ({ linking: false, state: SaveState.Idle() }),
    update: {
      Link: ($, { open }) => $.evolve({ linking: open, state: SaveState.Idle() }),
      Unlink: ($) =>
        $.evolve({ state: SaveState.Saving() }).run(
          UnlinkAccount.make({}).pipe(Command.map((state) => Message.Unlinked({ state }))),
        ),
      Unlinked: ($, { state }) => $.evolve({ state }),
    },
    view: (h, { linking, state }) => {
      const result = AsyncResult.getOrElse(h.queries.login, () => null);

      if (!result || result._tag === "Failed") {
        return SettingsRow(h, {
          title: "GitHub",
          control: h.span.class("text-sm text-ink-muted").children(result?.message ?? "Loading…"),
        });
      }

      if (!result.value) {
        return h.div.class("hidden");
      }

      return SettingsRow(h, {
        title: "GitHub",
        control: h.div.class("flex flex-wrap items-center gap-2 text-sm").children(
          result.value.login
            ? [
                h.span.attr("data-personal", "").children("@" + result.value.login),
                Button(h, {
                  tone: "quiet",
                  disabled: state._tag === "Saving",
                  onPress: Message.Unlink(),
                }).children("Unlink GitHub"),
              ]
            : Button(h, { tone: "quiet", onPress: Message.Link({ open: true }) }).children(
                "Link GitHub",
              ),
          SaveStatus(h, { state }),
          linking &&
            LinkAccount(h, {
              key: "identity",
              props: { account: null, connected: false, dialog: "Link your GitHub account" },
              onEmit: { Done: () => Message.Link({ open: false }) },
            }),
        ),
      });
    },
  })
  .pipe(Component.provide([GithubLogin.layer, UnlinkAccount.layer]));
