import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";

import { BackupKeyDialog } from "./BackupKeyDialog.ts";

export class StopEncrypting extends Command.Service<StopEncrypting>()("web/StopEncrypting", {
  args: {},
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => () =>
        save(hub.write((client) => client.SetBackupEncryption({ encrypted: false }))).pipe(
          Effect.map((state) => (state._tag === "Saved" ? SaveState.Idle() : state)),
        ),
    ),
  );
}

const Message = UiSchema.TaggedEnum({
  OpenedKey: {},
  ClosedKey: {},
  PressedTurnOff: {},
  Finished: { state: SaveState },
});

export const BackupEncryption = Html.component({
  name: "BackupEncryption",
  props: Schema.Struct({ encrypted: Schema.Boolean }),
  model: Schema.Struct({ state: SaveState, showsKey: Schema.Boolean }),
  message: Message,
})
  .make({
    init: () => ({ state: SaveState.Idle(), showsKey: false }),
    update: {
      OpenedKey: ($) => $.evolve({ showsKey: true, state: SaveState.Idle() }),
      ClosedKey: ($) => $.evolve({ showsKey: false }),
      Finished: ($, { state }) => $.evolve({ state }),
      PressedTurnOff: ($) =>
        $.model.state._tag === "Saving"
          ? $.model
          : $.evolve({ state: SaveState.Saving() }).run(
              StopEncrypting.make({}).pipe(Command.map((state) => Message.Finished({ state }))),
            ),
    },
    view: (h, { state, showsKey }) => {
      const { encrypted } = h.props;

      return h.div.class("mt-8").children(
        SettingsSection(h, {
          title: "Encryption",
          status: SaveStatus(h, { state }),
          children: [
            SettingsRow(h, {
              title: encrypted ? "New backups are encrypted" : "Backups aren't encrypted",
              description: encrypted
                ? "You need the backup key to restore them on another machine."
                : "Anyone who can read the bucket can read everything in them.",
              control: encrypted
                ? h.div
                    .class("flex flex-wrap gap-2")
                    .children(
                      Button(h, { onPress: Message.OpenedKey() }).children("Show backup key"),
                      Button(h, { onPress: Message.PressedTurnOff() }).children(
                        "Turn off encryption",
                      ),
                    )
                : Button(h, { onPress: Message.OpenedKey() }).children("Encrypt backups"),
            }),
          ],
        }),
        showsKey &&
          BackupKeyDialog(h, {
            key: "backup-key",
            props: { turnsOn: !encrypted },
            onEmit: { Closed: () => Message.ClosedKey() },
          }),
      );
    },
  })
  .pipe(Component.provide(StopEncrypting.layer));
