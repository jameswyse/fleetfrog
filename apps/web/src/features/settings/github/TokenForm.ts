import { Effect, Option, Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { externalLink } from "#/ui/guideLink.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";
import { TextField } from "#/ui/TextField.ts";
import { GithubToken } from "@fleetfrog/protocol/domain/github";

const newToken =
  "https://github.com/settings/personal-access-tokens/new?name=FleetFrog&pull_requests=read";

const tokenInput = Html.ref("GithubToken", "input");
const Secret = Schema.Redacted(GithubToken);

const Message = UiSchema.TaggedEnum({
  Refused: {},
  Submitted: { token: Secret },
  Finished: { state: SaveState },
  Disconnected: {},
});

export class ConnectGithub extends Command.Service<ConnectGithub>()("web/ConnectGithub", {
  args: { token: Secret },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ token }) =>
          save(hub.write((client) => client.ConnectGithub({ token: Redacted.value(token) }))),
    ),
  );
}

function submit({ fields }: Html.SubmitPayload) {
  return Schema.decodeOption(GithubToken)(fields.token ?? "").pipe(
    Option.match({
      onNone: () => Message.Refused(),
      onSome: (token) => Message.Submitted({ token: Redacted.make(token) }),
    }),
  );
}

export const TokenForm = Html.component({
  name: "TokenForm",
  props: Schema.Struct({ connected: Schema.Boolean }),
  model: Schema.Struct({ refused: Schema.Boolean, state: SaveState, saves: Schema.Int }),
  message: Message,
})
  .make({
    init: () => ({ refused: false, state: SaveState.Idle(), saves: 0 }),
    onPropsChange: ({ connected }, previous) =>
      previous.connected && !connected ? Message.Disconnected() : undefined,
    update: {
      Disconnected: ($) =>
        ($.model.state._tag === "Saving" ? $ : $.evolve({ state: SaveState.Idle() })).run(
          HtmlCommand.focus(tokenInput, () => Component.noop),
        ),
      Refused: ($) =>
        $.evolve({ refused: true, state: SaveState.Idle() }).run(
          HtmlCommand.focus(tokenInput, () => Component.noop),
        ),
      Submitted: ($, { token }) =>
        $.model.state._tag === "Saving"
          ? $.model
          : $.evolve({ refused: false, state: SaveState.Saving() }).run(
              ConnectGithub.make({ token }).pipe(
                Command.map((state) => Message.Finished({ state })),
              ),
            ),
      Finished: ($, { state }) =>
        state._tag === "Failed"
          ? $.evolve({ state }).run(HtmlCommand.focus(tokenInput, () => Component.noop))
          : $.evolve({ state, saves: $.model.saves + 1 }),
    },
    view: (h, { refused, state, saves }) => {
      const { connected } = h.props;
      const saving = state._tag === "Saving";

      return h.form
        .attrs({ novalidate: "", method: "post" })
        .on("submit", submit)
        .children(
          SettingsSection(h, {
            title: connected ? "Replace the token" : "Connect GitHub",
            children: [
              h.div.class("space-y-4 px-5 py-4").children(
                h.div
                  .class("space-y-2 text-sm text-ink-muted")
                  .children(
                    !connected && [
                      h.p(
                        "The hub can read open pull requests from GitHub itself. People then see them in Repos when no machine has the branch, and while every machine is asleep.",
                      ),
                      h.p(
                        "Everyone who can see a repository in FleetFrog will see its open pull requests, even if they can't open it on GitHub.",
                      ),
                    ],
                    h.p(
                      "Use a fine-grained token that can only read pull requests. It covers repositories of one person or organisation, and you choose which ones on GitHub.",
                    ),
                  ),
                externalLink(h, "Create a token on GitHub", newToken),
                h.div.key(String(saves)).children(
                  TextField(h, {
                    name: "token",
                    label: "Token",
                    error: refused
                      ? "Enter a fine-grained token. It starts with github_pat_."
                      : state._tag === "Failed"
                        ? state.message
                        : undefined,
                    element: h.input.ref(tokenInput).attrs({
                      type: "password",
                      autocomplete: "off",
                      autocapitalize: "none",
                      spellcheck: "false",
                      placeholder: "github_pat_…",
                      readonly: saving ? "" : undefined,
                    }),
                  }),
                ),
                h.div.class("flex flex-wrap items-center justify-between gap-3").children(
                  SaveStatus(h, {
                    state: state._tag === "Saved" ? state : SaveState.Idle(),
                  }),
                  Button(h, {
                    tone: "primary",
                    type: "submit",
                    disabled: saving,
                    className: "ms-auto",
                  }).children(
                    saving ? "Checking the token…" : connected ? "Replace token" : "Connect",
                  ),
                ),
              ),
            ],
          }),
        );
    },
  })
  .pipe(Component.provide(ConnectGithub.layer));
