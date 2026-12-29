import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub, watchResult } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow } from "#/ui/SettingsSection.ts";
import { GithubProfile } from "@fleetfrog/protocol/dashboard/rpcs";
import { githubUsernameProblem } from "@fleetfrog/protocol/domain/github";

const remove = Html.ref("Remove username", "button");
const input = Html.ref("GitHub username", "input");

export class SaveUsername extends Command.Service<SaveUsername>()("web/SaveGithubUsername", {
  args: { username: Schema.NullOr(Schema.String) },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ username }) =>
          save(hub.write((client) => client.LinkGithub({ username }))),
    ),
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
  Changed: { linked: Schema.Boolean },
  Submitted: { username: Schema.NullOr(Schema.String) },
  Finished: { state: SaveState },
});

const Events = UiSchema.TaggedEnum({ Linking: { pending: Schema.Boolean } });

const focus = HtmlCommand.focus(input, () => Component.noop);

export const GithubIdentity = Html.component({
  name: "GithubIdentity",
  props: Schema.Struct({ owner: Schema.String, inline: Schema.optionalKey(Schema.Boolean) }),
  model: Schema.Struct({ state: SaveState, focusLinked: Schema.NullOr(Schema.Boolean) }),
  events: Events,
  message: Message,
  queries: {
    login: {
      query: GithubLogin,
      args: ({ props }) => ({ owner: props.owner }),
      onChange: (result) => {
        const entry = AsyncResult.getOrElse(result, () => null);

        return entry?._tag === "Ready" && entry.value
          ? Message.Changed({ linked: entry.value.login !== null })
          : undefined;
      },
    },
  },
})
  .make({
    init: () => ({ state: SaveState.Idle(), focusLinked: null }),
    update: {
      Changed: ($, { linked }) => {
        if ($.model.focusLinked !== linked) {
          return $;
        }

        return $.evolve({ focusLinked: null }).run(
          linked ? HtmlCommand.focus(remove, () => Component.noop) : focus,
        );
      },
      Submitted: ($, { username }) => {
        const message = username === null ? null : githubUsernameProblem(username);

        if (message) {
          return $.evolve({ state: SaveState.Failed({ message }) }).run(focus);
        }

        const saving = $.evolve({
          state: SaveState.Saving(),
          focusLinked: $.props.inline ? null : username !== null,
        }).run(
          SaveUsername.make({ username }).pipe(Command.map((state) => Message.Finished({ state }))),
        );

        return $.props.inline ? saving.emit(Events.Linking({ pending: true })) : saving;
      },
      Finished: ($, { state }) => {
        if (state._tag !== "Failed") {
          return $.evolve({ state });
        }

        const failed = $.evolve({ state, focusLinked: null }).run(focus);

        return $.props.inline ? failed.emit(Events.Linking({ pending: false })) : failed;
      },
    },
    view: (h, { state }) => {
      const result = AsyncResult.getOrElse(h.queries.login, () => null);
      const title = "GitHub username";

      if (!result || result._tag === "Failed") {
        return SettingsRow(h, {
          title,
          control: h.span.class("text-sm text-ink-muted").children(result?.message ?? "Loading…"),
        });
      }

      if (!result.value) {
        return h.div.class("hidden");
      }

      const { login } = result.value;
      const disabled = state._tag === "Saving";
      const invalid = state._tag === "Failed";
      const description = h.props.inline ? undefined : "github-username-description";

      const control = h.form
        .class("flex max-w-full flex-wrap items-center gap-2 text-sm")
        .on("submit", ({ fields }) =>
          Message.Submitted({ username: (fields.username ?? "").trim().replace(/^@/u, "") }),
        )
        .children(
          login
            ? [
                h.span
                  .attr("data-personal", "")
                  .class("break-all")
                  .children("@" + login),
                Button(h, {
                  tone: "quiet",
                  disabled,
                  focusableWhenDisabled: true,
                  onPress: Message.Submitted({ username: null }),
                })
                  .ref(remove)
                  .children("Remove username"),
              ]
            : [
                h.props.inline &&
                  h.label.attr("for", "github-username").class("font-medium").children(title),
                h.input
                  .ref(input)
                  .attrs({
                    id: "github-username",
                    name: "username",
                    type: "text",
                    autocomplete: "section-github username",
                    autocapitalize: "none",
                    spellcheck: "false",
                    "data-personal": "",
                    readonly: disabled ? "" : undefined,
                    "aria-invalid": invalid ? "true" : undefined,
                    "aria-describedby": invalid ? "github-username-status" : description,
                  })
                  .class(
                    "min-h-9 w-44 max-w-full rounded-md border border-line bg-canvas px-2.5 aria-invalid:border-danger",
                  ),
                Button(h, { type: "submit", disabled }).children(
                  h.props.inline ? "Find my pull requests" : "Save",
                ),
              ],
          h.div.attr("id", "github-username-status").children(SaveStatus(h, { state })),
        );

      return h.props.inline
        ? control
        : SettingsRow(h, {
            title,
            ...(!login && { htmlFor: "github-username" }),
            description: "Find your pull requests and review requests.",
            control,
          });
    },
  })
  .pipe(Component.provide([GithubLogin.layer, SaveUsername.layer]));
