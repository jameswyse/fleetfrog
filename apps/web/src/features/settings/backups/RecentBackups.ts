import { DateTime, Effect, Predicate, Schema } from "effect";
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

import { BucketForm } from "./BucketForm.ts";
import { TurnOffBackups } from "./TurnOffBackups.ts";

export class RequestBackup extends Command.Service<RequestBackup>()("web/RequestBackup", {
  args: {},
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => () =>
        save(hub.write((client) => client.BackUpNow(), { task: "start a backup" })).pipe(
          Effect.map((state) => (state._tag === "Saved" ? SaveState.Idle() : state)),
        ),
    ),
  );
}

const Message = UiSchema.TaggedEnum({
  PressedBackUp: {},
  Requested: { state: SaveState },
  PressedChangeBucket: {},
  PressedTurnOff: {},
  ClosedDialog: {},
});

function announce({ running, failed }: BackupStatus) {
  if (running === null) {
    return failed !== null && "The last backup failed";
  }

  return running.checking ? "Checking the backup" : "Backing up";
}

function describeRunning({ sent, checking }: NonNullable<BackupStatus["running"]>) {
  if (checking) {
    return "Checking that the backup can be read back";
  }

  return sent === 0 ? "Copying the database" : `${formatBytes(sent)} saved to the bucket`;
}

export const RecentBackups = Html.component({
  name: "RecentBackups",
  props: Schema.Struct({ status: BackupStatus }),
  model: Schema.Struct({
    request: SaveState,
    dialog: Schema.NullOr(Schema.Literals(["Bucket", "TurnOff"])),
  }),
  message: Message,
})
  .make({
    init: () => ({ request: SaveState.Idle(), dialog: null }),
    update: {
      PressedBackUp: ($) =>
        $.props.status.running === null
          ? $.run(RequestBackup.make({}).pipe(Command.map((state) => Message.Requested({ state }))))
          : $.model,
      Requested: ($, { state }) => $.evolve({ request: state }),
      PressedChangeBucket: ($) => $.evolve({ dialog: "Bucket" }),
      PressedTurnOff: ($) => $.evolve({ dialog: "TurnOff" }),
      ClosedDialog: ($) => $.evolve({ dialog: null }),
    },
    view: (h, { request, dialog }) => {
      const { settings, running, finished, failed, checked, next } = h.props.status;

      const backUpNow = Button(h, {
        onPress: Message.PressedBackUp(),
        disabled: running !== null,
        focusableWhenDisabled: true,
      }).children("Back up now");

      const announced = announce(h.props.status);

      return h.div.children(
        h.p.attr("role", "status").class("sr-only").children(announced),
        SettingsSection(h, {
          title: "Status",
          status: SaveStatus(h, { state: request }),
          children: [
            failed !== null &&
              h.div
                .key("failed")
                .class("flex gap-3 bg-danger-soft px-5 py-4 max-xs:px-3 text-sm")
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
            checked !== null &&
              SettingsRow(h, {
                title: "Last check",
                description: h.span.children(
                  RelativeTime(h, { key: "checked", props: { at: checked.at } }),
                  " · Downloaded a backup and read all of it",
                ),
              }),
            running === null
              ? SettingsRow(h, {
                  title: "Next backup",
                  description: next === null ? "Soon" : dateAndTime.format(DateTime.toDate(next)),
                })
              : SettingsRow(h, {
                  title: "Backing up now",
                  description: describeRunning(running),
                }),
            settings !== null &&
              SettingsRow(h, {
                title: "Bucket",
                description: h.span
                  .class("wrap-anywhere")
                  .children(
                    [settings.bucket, settings.folder].filter(Predicate.isNotNull).join("/"),
                    ` at ${new URL(settings.endpoint).host}`,
                  ),
                control: h.div
                  .class("flex flex-wrap gap-2")
                  .children(
                    Button(h, { onPress: Message.PressedChangeBucket() }).children("Change bucket"),
                    Button(h, { onPress: Message.PressedTurnOff() }).children("Turn off backups"),
                  ),
              }),
          ],
        }),
        h.p
          .class("mt-3 px-1")
          .children(guideLink(h, "Restore guide", "backups.md#restore-from-a-bucket")),
        dialog === "Bucket" &&
          BucketForm(h, {
            key: "bucket",
            props: { saved: settings, part: "Bucket", lastBytes: null },
            onEmit: { Done: () => Message.ClosedDialog() },
          }),
        dialog === "TurnOff" &&
          TurnOffBackups(h, {
            key: "turn-off",
            props: {},
            onEmit: { Closed: () => Message.ClosedDialog() },
          }),
      );
    },
  })
  .pipe(Component.provide(RequestBackup.layer));
