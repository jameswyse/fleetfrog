import { Effect, Option, Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { externalLink } from "#/ui/guideLink.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";
import { TextField } from "#/ui/TextField.ts";

import type { DashboardClient, DashboardError } from "#/rpc/dashboardClient.ts";

export function connectionForm({
  service,
  secret,
  label,
  placeholder,
  invalid,
  purpose,
  advice,
  create,
  connect,
}: {
  readonly service: string;
  readonly secret: Schema.Codec<string>;
  readonly label: "Token" | "Key";
  readonly placeholder: string;
  readonly invalid: string;
  readonly purpose: ReadonlyArray<string>;
  readonly advice: string;
  readonly create: { readonly text: string; readonly href: string };
  readonly connect: (
    client: DashboardClient,
    secret: string,
  ) => Effect.Effect<void, DashboardError>;
}) {
  const noun = label.toLowerCase();
  const input = Html.ref(`${service} ${noun}`, "input");
  const Secret = Schema.Redacted(secret);

  const Message = UiSchema.TaggedEnum({
    Refused: {},
    Submitted: { secret: Secret },
    Finished: { state: SaveState },
    Disconnected: {},
  });

  class Connect extends Command.Service<Connect>()(`web/Connect${service}`, {
    args: { secret: Secret },
    success: SaveState,
  }) {
    static readonly layer = this.toLayer(
      Effect.map(
        Hub,
        (hub) => (args) =>
          save(hub.write((client) => connect(client, Redacted.value(args.secret)))),
      ),
    );
  }

  const focusInput = HtmlCommand.focus(input, () => Component.noop);

  const submit = ({ fields }: Html.SubmitPayload) =>
    Schema.decodeOption(secret)(fields[noun] ?? "").pipe(
      Option.match({
        onNone: () => Message.Refused(),
        onSome: (value) => Message.Submitted({ secret: Redacted.make(value) }),
      }),
    );

  const Form = Html.component({
    name: `${service}Form`,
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
            focusInput,
          ),
        Refused: ($) => $.evolve({ refused: true, state: SaveState.Idle() }).run(focusInput),
        Submitted: ($, args) =>
          $.model.state._tag === "Saving"
            ? $.model
            : $.evolve({ refused: false, state: SaveState.Saving() }).run(
                Connect.make({ secret: args.secret }).pipe(
                  Command.map((state) => Message.Finished({ state })),
                ),
              ),
        Finished: ($, { state }) =>
          state._tag === "Failed"
            ? $.evolve({ state }).run(focusInput)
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
              title: connected ? `Replace the ${noun}` : `Connect ${service}`,
              children: [
                h.div.class("space-y-4 px-5 py-4").children(
                  h.div
                    .class("space-y-2 text-sm text-ink-muted")
                    .children(!connected && purpose.map((text) => h.p(text)), h.p(advice)),
                  externalLink(h, create.text, create.href),
                  h.div.key(String(saves)).children(
                    TextField(h, {
                      name: noun,
                      label,
                      error: refused
                        ? invalid
                        : state._tag === "Failed"
                          ? state.message
                          : undefined,
                      element: h.input.ref(input).attrs({
                        type: "password",
                        autocomplete: "off",
                        autocapitalize: "none",
                        spellcheck: "false",
                        placeholder,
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
                      saving ? `Checking the ${noun}…` : connected ? `Replace ${noun}` : "Connect",
                    ),
                  ),
                ),
              ],
            }),
          );
      },
    })
    .pipe(Component.provide(Connect.layer));

  return { Connect, Form };
}
