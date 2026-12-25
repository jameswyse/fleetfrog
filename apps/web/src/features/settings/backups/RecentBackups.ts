import { DateTime, Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { TriangleAlert } from "lucide";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { guideLink } from "#/ui/guideLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { BackupStatus } from "@fleetfrog/protocol/domain/backup";

import { TurnOffBackups } from "./TurnOffBackups.ts";

export class RequestBackup extends Command.Service<RequestBackup>()("web/RequestBackup", {
  args: {},
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => () =>
        save(hub.write((client) => client.BackUpNow())).pipe(
          Effect.map((state) => (state._tag === "Saved" ? SaveState.Idle() : state)),
        ),
    ),
  );
}

const Message = UiSchema.TaggedEnum({
  PressedBackUp: {},
  Requested: { state: SaveState },
  PressedTurnOff: {},
  ClosedTurnOff: {},
});

export const RecentBackups = Html.component({
  name: "RecentBackups",
  props: Schema.Struct({ status: BackupStatus }),
  model: Schema.Struct({ request: SaveState, turningOff: Schema.Boolean }),
  message: Message,
})
  .make({
    init: () => ({ request: SaveState.Idle(), turningOff: false }),
    update: {
      PressedBackUp: ($) =>
        $.props.status.running === null
          ? $.run(RequestBackup.make({}).pipe(Command.map((state) => Message.Requested({ state }))))
          : $.model,
      Requested: ($, { state }) => $.evolve({ request: state }),
      PressedTurnOff: ($) => $.evolve({ turningOff: true }),
      ClosedTurnOff: ($) => $.evolve({ turningOff: false }),
    },
    view: (h, { request, turningOff }) => {
      const { running, finished, failed, next } = h.props.status;

      const backUpNow = Button(h, {
        onPress: Message.PressedBackUp(),
        disabled: running !== null,
        focusableWhenDisabled: true,
      }).children("Back up now");

      const turnOff = Button(h, { onPress: Message.PressedTurnOff() }).children("Turn off backups");

      const announced =
        running === null ? failed !== null && "The last backup failed" : "Backing up";

      return h.div.children(
        h.p.attr("role", "status").class("sr-only").children(announced),
        SettingsSection(h, {
          title: "Status",
          status: SaveStatus(h, { state: request }),
          children: [
            failed !== null &&
              h.div
                .key("failed")
                .class("flex gap-3 bg-danger-soft px-5 py-4 text-sm")
                .children(
                  Icon(h, TriangleAlert, "mt-0.5 shrink-0 text-danger"),
                  h.div
                    .class("min-w-0 wrap-anywhere")
                    .children(
                      h.p
                        .class("font-medium text-danger")
                        .children(
                          "The last attempt failed ",
                          RelativeTime(h, { key: "failed", props: { at: failed.at } }),
                        ),
                      h.p.class("mt-0.5").children(failed.reason),
                    ),
                ),
            SettingsRow(h, {
              title: failed === null ? "Last backup" : "Last successful backup",
              description:
                finished === null
                  ? "None yet"
                  : h.span.children(
                      RelativeTime(h, { key: "finished", props: { at: finished.at } }),
                      ` · ${formatBytes(finished.bytes)}`,
                    ),
              control: backUpNow,
            }),
            running === null
              ? SettingsRow(h, {
                  title: "Next backup",
                  description: next === null ? "Soon" : dateAndTime.format(DateTime.toDate(next)),
                  control: turnOff,
                })
              : SettingsRow(h, {
                  title: "Backing up now",
                  description:
                    running.sent === 0
                      ? "Copying the database"
                      : `${formatBytes(running.sent)} saved to the bucket`,
                  control: turnOff,
                }),
          ],
        }),
        h.p
          .class("mt-3 px-1")
          .children(guideLink(h, "Restore guide", "backups.md#restore-from-a-bucket")),
        turningOff &&
          TurnOffBackups(h, {
            key: "turn-off",
            props: {},
            onEmit: { Closed: () => Message.ClosedTurnOff() },
          }),
      );
    },
  })
  .pipe(Component.provide(RequestBackup.layer));
