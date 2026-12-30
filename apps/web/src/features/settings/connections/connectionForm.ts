import { Effect, Option, Predicate, Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { caution } from "#/ui/caution.ts";
import { CopyIconButton } from "#/ui/CopyIconButton.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { externalLink } from "#/ui/guideLink.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { TextField } from "#/ui/TextField.ts";

import type { DashboardClient, DashboardError } from "#/rpc/dashboardClient.ts";

const Props = Schema.Struct({
  connected: Schema.Boolean,
  account: Schema.NullOr(Schema.String),
  dialog: Schema.NullOr(Schema.String),
  permissions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        label: Schema.String,
        hint: Schema.Array(Schema.Union([Schema.String, Schema.Struct({ strong: Schema.String })])),
      }),
    ),
  ),
});

const Events = UiSchema.TaggedEnum({ Done: {} });

export function connectionForm({
  service,
  secret,
  label,
  placeholder,
  invalid,
  explain,
  risk = () => null,
  command = null,
  create,
  connect,
}: {
  readonly service: string;
  readonly secret: Schema.Codec<string>;
  readonly label: "Token" | "Key" | "Client secret";
  readonly placeholder: string;
  readonly invalid: string;
  readonly explain: (props: typeof Props.Type) => ReadonlyArray<string>;
  readonly risk?: (props: typeof Props.Type) => string | null;
  readonly command?: string | null;
  readonly create: (
    account: string | null,
    permissions: ReadonlyArray<string>,
  ) => { readonly text: string; readonly href: string };
  readonly connect: (
    client: DashboardClient,
    secret: string,
    account: string | null,
  ) => Effect.Effect<void, DashboardError>;
}) {
  const noun = label.toLowerCase();
  const field = noun.replace(" ", "-");
  const input = Html.ref(`${service} ${noun}`, "input");
  const Secret = Schema.Redacted(secret);

  const Message = UiSchema.TaggedEnum({
    ChosePermission: { name: Schema.String, checked: Schema.Boolean },
    Refused: {},
    Submitted: { secret: Secret },
    Finished: { state: SaveState },
    Disconnected: {},
    Closed: {},
  });

  class Connect extends Command.Service<Connect>()(`web/Connect${service}`, {
    args: { secret: Secret, account: Props.fields.account },
    success: SaveState,
  }) {
    static readonly layer = this.toLayer(
      Effect.map(
        Hub,
        (hub) =>
          ({ secret: entered, account }) =>
            save(hub.write((client) => connect(client, Redacted.value(entered), account))),
      ),
    );
  }

  const focusInput = (account: string | null) =>
    HtmlCommand.focus(input.at(account ?? ""), () => Component.noop);

  const submit = ({ fields }: Html.SubmitPayload) =>
    Schema.decodeOption(secret)(fields[field] ?? "").pipe(
      Option.match({
        onNone: () => Message.Refused(),
        onSome: (value) => Message.Submitted({ secret: Redacted.make(value) }),
      }),
    );

  const Form = Html.component({
    name: `${service}Form`,
    props: Props,
    model: Schema.Struct({
      selected: Schema.Array(Schema.String),
      refused: Schema.Boolean,
      state: SaveState,
      saves: Schema.Int,
    }),
    message: Message,
    events: Events,
  })
    .make({
      init: () => ({ selected: [], refused: false, state: SaveState.Idle(), saves: 0 }),
      onPropsChange: ({ connected }, previous) =>
        previous.connected && !connected ? Message.Disconnected() : undefined,
      update: {
        ChosePermission: ($, { name, checked }) =>
          $.evolve({
            selected: checked
              ? [...$.model.selected, name]
              : $.model.selected.filter((other) => other !== name),
          }),
        Closed: ($) => $.emit(Events.Done()),
        Disconnected: ($) =>
          $.evolve({
            selected: [],
            state: $.model.state._tag === "Saving" ? $.model.state : SaveState.Idle(),
          }).run(focusInput($.props.account)),
        Refused: ($) =>
          $.evolve({ refused: true, state: SaveState.Idle() }).run(focusInput($.props.account)),
        Submitted: ($, args) =>
          $.model.state._tag === "Saving"
            ? $.model
            : $.evolve({ refused: false, state: SaveState.Saving() }).run(
                Connect.make({ secret: args.secret, account: $.props.account }).pipe(
                  Command.map((state) => Message.Finished({ state })),
                ),
              ),
        Finished: ($, { state }) =>
          state._tag === "Failed"
            ? $.evolve({ state }).run(focusInput($.props.account))
            : $.evolve({ state, saves: $.model.saves + 1 }).emit(Events.Done()),
      },
      view: (h, { refused, state, saves, selected }) => {
        const { connected, account, dialog } = h.props;
        const { text, href } = create(account, selected);
        const warning = risk(h.props);
        const saving = state._tag === "Saving";

        const form = h.form
          .attrs({ novalidate: "", method: "post" })
          .class("space-y-4")
          .on("submit", submit)
          .children(
            h.div
              .class("space-y-2 text-sm text-ink-muted")
              .children(explain(h.props).map((paragraph) => h.p(paragraph))),
            warning !== null && caution(h, warning),
            command !== null &&
              h.div
                .class(
                  "flex items-start justify-between gap-2 rounded-md border border-line bg-fill py-1 ps-3 pe-1",
                )
                .children(
                  h.code
                    .attr("dir", "ltr")
                    .class("min-w-0 py-1.5 font-mono text-xs wrap-anywhere select-all")
                    .children(command),
                  CopyIconButton(h, {
                    key: "command",
                    props: { label: "Copy command", text: command },
                  }),
                ),
            h.props.permissions?.map(({ name, label: description, hint }) =>
              h.label
                .key(name)
                .class("flex min-h-10 cursor-pointer items-start gap-2 text-sm")
                .children(
                  h.input
                    .attrs({ type: "checkbox" })
                    .class("mt-0.5 size-4 shrink-0 accent-accent")
                    .checked(selected.includes(name))
                    .on("change", ({ checked }) => Message.ChosePermission({ name, checked })),
                  h.span.children(
                    description,
                    h.span
                      .class("block text-ink-muted")
                      .children(
                        hint.map((part) =>
                          Predicate.isString(part) ? part : h.strong(part.strong),
                        ),
                      ),
                  ),
                ),
            ),
            externalLink(h, text, href),
            h.div.key(String(saves)).children(
              TextField(h, {
                name: field,
                label,
                error: refused ? invalid : state._tag === "Failed" ? state.message : undefined,
                element: h.input.ref(input.at(account ?? "")).attrs({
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
          );

        return dialog === null
          ? form
          : Dialog(h, {
              key: "dialog",
              title: dialog,
              open: true,
              onClose: Message.Closed(),
              dismissible: !saving,
              content: [form],
            });
      },
    })
    .pipe(Component.provide(Connect.layer));

  return { Connect, Form };
}
