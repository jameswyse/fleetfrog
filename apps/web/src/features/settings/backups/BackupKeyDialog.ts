import { Effect, Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { caution } from "#/ui/caution.ts";
import { CopyButton } from "#/ui/CopyButton.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { save, saveFailure, SaveState } from "#/ui/SaveState.ts";

import { choice, control } from "../clients/accessStyles.ts";

const Key = UiSchema.TaggedEnum({
  Loading: {},
  Shown: { secret: Schema.Redacted(Schema.String), recipient: Schema.String },
  Missing: { message: Schema.String },
});

export class ReadBackupKey extends Command.Service<ReadBackupKey>()("web/ReadBackupKey", {
  args: {},
  success: Key,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => () =>
        hub
          .write((client) => client.ShowBackupKey(), { whenLate: "ignore" })
          .pipe(
            Effect.match({
              onSuccess: ({ secret, recipient }) =>
                Key.Shown({ secret: Redacted.make(secret), recipient }),
              onFailure: (error) => Key.Missing({ message: saveFailure(error).message }),
            }),
          ),
    ),
  );
}

export class StartEncrypting extends Command.Service<StartEncrypting>()("web/StartEncrypting", {
  args: { recipient: Schema.String },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ recipient }) =>
          save(hub.write((client) => client.SetBackupEncryption({ recipient }))),
    ),
  );
}

const Message = UiSchema.TaggedEnum({
  Read: { key: Key },
  Ticked: { checked: Schema.Boolean },
  Submitted: {},
  Finished: { state: SaveState },
  Closed: {},
});

const keptElsewhere = Html.ref("KeptElsewhere", "input");

const focusTick = HtmlCommand.focus(keptElsewhere, () => Component.noop);

const keyFile = (secret: Redacted.Redacted) =>
  "data:text/plain;charset=utf-8," +
  encodeURIComponent(`# FleetFrog backup key\n${Redacted.value(secret)}\n`);

export const BackupKeyDialog = Html.component({
  name: "BackupKeyDialog",
  props: Schema.Struct({ turnsOn: Schema.Boolean, approval: Schema.optionalKey(Schema.Boolean) }),
  model: Schema.Struct({
    key: Key,
    ticked: Schema.Boolean,
    needsTick: Schema.Boolean,
    state: SaveState,
  }),
  message: Message,
  events: UiSchema.TaggedEnum({ Closed: { recipient: Schema.optionalKey(Schema.String) } }),
})
  .make({
    init: ($) =>
      $.set({
        key: Key.Loading(),
        ticked: false,
        needsTick: false,
        state: SaveState.Idle(),
      }).run(ReadBackupKey.make({}).pipe(Command.map((key) => Message.Read({ key })))),
    update: {
      Read: ($, { key }) => $.evolve({ key }),
      Ticked: ($, { checked }) => $.evolve({ ticked: checked, needsTick: false }),
      Submitted: ($) => {
        const { key, state } = $.model;

        if (state._tag === "Saving" || key._tag !== "Shown") {
          return $.model;
        }

        if ($.props.approval && $.model.ticked) {
          return $.emit({ _tag: "Closed", recipient: key.recipient });
        }

        return $.model.ticked
          ? $.evolve({ state: SaveState.Saving() }).run(
              StartEncrypting.make({ recipient: key.recipient }).pipe(
                Command.map((outcome) => Message.Finished({ state: outcome })),
              ),
            )
          : $.evolve({ needsTick: true }).run(focusTick);
      },
      Finished: ($, { state }) =>
        state._tag === "Saved" ? $.emit({ _tag: "Closed" }) : $.evolve({ state }),
      Closed: ($) => $.emit({ _tag: "Closed" }),
    },
    view: (h, { key, ticked, needsTick, state }) => {
      const { turnsOn } = h.props;
      const pending = state._tag === "Saving";

      const shownKey = key._tag === "Shown" && [
        h.p
          .class(
            "rounded-lg bg-surface-raised px-3 py-2.5 font-mono text-sm wrap-anywhere select-all",
          )
          .attr("translate", "no")
          .children(Redacted.value(key.secret)),
        h.div.class("flex flex-wrap gap-2").children(
          CopyButton(h, {
            key: "copy-key",
            props: {
              text: key.secret,
              label: "Copy key",
              tone: "secondary",
              whenCopied: "Copied the backup key",
              whenRefused: "Couldn't copy. Select the key and copy it yourself.",
            },
          }),
          h.a
            .class(
              "inline-flex min-h-9 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium text-ink transition-colors hover:bg-surface-raised",
            )
            .attrs({ href: keyFile(key.secret), download: "fleetfrog-backup-key.txt" })
            .children("Download key"),
        ),
        caution(
          h,
          "If you lose this hub and this key, nobody can open the backups. Keep the key somewhere else, such as a password manager.",
        ),
      ];

      const confirmation = turnsOn &&
        key._tag === "Shown" && [
          h.div.children(
            h.label.class(choice).children(
              h.input
                .ref(keptElsewhere)
                .class(control)
                .attrs({
                  type: "checkbox",
                  "aria-invalid": needsTick ? "true" : undefined,
                  "aria-describedby": "kept-elsewhere-error",
                })
                .checked(ticked)
                .on("change", ({ checked }) => Message.Ticked({ checked })),
              "I've saved this key somewhere other than this hub",
            ),
            h.p
              .attr("id", "kept-elsewhere-error")
              .class("text-danger empty:hidden")
              .children(needsTick && "Save the key, then tick this box."),
          ),
          h.p.class("text-ink-muted").children("Backups already in the bucket stay as they are."),
        ];

      return Dialog(h, {
        key: "backup-key",
        title: turnsOn ? "Encrypt backups" : "Backup key",
        open: true,
        onClose: Message.Closed(),
        dismissible: !pending,
        content: [
          h.div.class("space-y-4 text-sm").children(
            h.p("To restore an encrypted backup on another machine, you need this key."),
            h.p
              .attr("role", "status")
              .class("empty:hidden")
              .children(
                key._tag === "Loading" && "Getting the key…",
                key._tag === "Missing" && h.span.class("text-danger").children(key.message),
                state._tag === "Failed" && h.span.class("text-danger").children(state.message),
              ),
            shownKey,
            confirmation,
            h.div.class("flex flex-wrap justify-end gap-3").children(
              Button(h, { onPress: Message.Closed(), disabled: pending }).children(
                turnsOn ? "Cancel" : "Close",
              ),
              turnsOn &&
                key._tag === "Shown" &&
                Button(h, {
                  tone: "primary",
                  onPress: Message.Submitted(),
                  disabled: pending,
                }).children(
                  pending
                    ? "Encrypting…"
                    : h.props.approval
                      ? "Approve and encrypt"
                      : "Encrypt backups",
                ),
            ),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide(ReadBackupKey.layer), Component.provide(StartEncrypting.layer));
