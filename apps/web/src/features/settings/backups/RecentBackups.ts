import { DateTime, Effect, Schema, Struct } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { TriangleAlert } from "lucide";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { timeOfDay } from "#/ui/dateFormats.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { guideLink } from "#/ui/guideLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import {
  BackupPolicy,
  BackupStatus,
  BackupVolume,
  type BackupProgress,
} from "@fleetfrog/protocol/domain/backup";

import { BucketForm, defaultPolicy } from "./BucketForm.ts";
import { TurnOffBackups } from "./TurnOffBackups.ts";

const dayAndTime = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
});

export class RequestBackup extends Command.Service<RequestBackup>()("web/RequestBackup", {
  args: { folder: Schema.Boolean },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ folder }) =>
          save(
            hub.write((client) => (folder ? client.BackUpToFolder() : client.BackUpNow()), {
              task: "start a backup",
            }),
          ).pipe(Effect.map((state) => (state._tag === "Saved" ? SaveState.Idle() : state))),
    ),
  );
}

const Drive = UiSchema.TaggedEnum({
  Checking: {},
  Found: { drive: BackupVolume },
  Missing: { message: Schema.String },
});

export class InspectDrive extends Command.Service<InspectDrive>()("web/InspectDrive", {
  args: {},
  success: Drive,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => () =>
        hub
          .write((client) => client.InspectBackupFolder(), { whenLate: "ignore" })
          .pipe(
            Effect.match({
              onSuccess: (drive) => Drive.Found({ drive }),
              onFailure: (error) => Drive.Missing({ message: error.message }),
            }),
          ),
    ),
  );
}

export class SaveFolder extends Command.Service<SaveFolder>()("web/SaveFolder", {
  args: { drive: Schema.NullOr(BackupVolume), policy: BackupPolicy },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ drive, policy }) =>
          save(
            hub.write((client) =>
              drive ? client.SetBackupFolder({ drive, policy }) : client.DisableBackupFolder(),
            ),
          ),
    ),
  );
}

const Message = UiSchema.TaggedEnum({
  PressedBackUp: { folder: Schema.Boolean },
  Requested: { state: SaveState },
  ManageBucket: {},
  DisableBucket: {},
  ManageFolder: {},
  Inspect: {},
  Inspected: { result: Drive },
  Save: { drive: Schema.NullOr(BackupVolume) },
  Saved: { state: SaveState },
  Closed: {},
});

const schedule = ({ settings, mounted }: BackupStatus) =>
  settings
    ? Struct.pick(settings, Struct.keys(BackupPolicy.fields))
    : (mounted?.policy ?? defaultPolicy());

export const RecentBackups = Html.component({
  name: "RecentBackups",
  props: Schema.Struct({ status: BackupStatus }),
  model: Schema.Struct({
    request: SaveState,
    dialog: Schema.NullOr(Schema.Literals(["Bucket", "TurnOff", "Folder", "Inspect"])),
    inspection: Drive,
  }),
  message: Message,
})
  .make({
    init: () => ({ request: SaveState.Idle(), dialog: null, inspection: Drive.Checking() }),
    update: {
      PressedBackUp: ($, { folder }) =>
        (folder ? $.props.status.mounted : $.props.status)?.running === null
          ? $.run(
              RequestBackup.make({ folder }).pipe(
                Command.map((state) => Message.Requested({ state })),
              ),
            )
          : $.model,
      Requested: ($, { state }) => $.evolve({ request: state }),
      ManageBucket: ($) => $.evolve({ dialog: "Bucket" }),
      DisableBucket: ($) => $.evolve({ dialog: "TurnOff" }),
      ManageFolder: ($) => $.evolve({ dialog: "Folder", request: SaveState.Idle() }),
      Inspect: ($) =>
        $.evolve({
          dialog: "Inspect",
          inspection: Drive.Checking(),
          request: SaveState.Idle(),
        }).run(InspectDrive.make({}).pipe(Command.map((result) => Message.Inspected({ result })))),
      Inspected: ($, { result }) => $.evolve({ inspection: result }),
      Save: ($, { drive }) =>
        $.evolve({ request: SaveState.Saving() }).run(
          SaveFolder.make({ drive, policy: schedule($.props.status) }).pipe(
            Command.map((state) => Message.Saved({ state })),
          ),
        ),
      Saved: ($, { state }) =>
        state._tag === "Saved"
          ? $.evolve({ request: SaveState.Idle(), dialog: null })
          : $.evolve({ request: state }),
      Closed: ($) => $.evolve({ dialog: null, request: SaveState.Idle() }),
    },
    view: (h, { request, dialog, inspection }) => {
      const status = h.props.status;
      const { settings, mounted } = status;

      const next = [status.next, mounted?.next]
        .filter((time) => time !== null && time !== undefined)
        .toSorted(DateTime.Order)[0];

      const every = schedule(status).every;

      const nextFormat =
        every === "day" || every === "6 hours" || every === "12 hours" ? timeOfDay : dayAndTime;

      const saving = request._tag === "Saving";

      const row = (
        folder: boolean,
        title: string,
        description: string,
        progress: BackupProgress,
      ) => {
        const { running, finished, checked, failed } = progress;
        const key = folder ? "folder" : "bucket";

        const runningText = () => {
          if (!running) {
            return "";
          }

          if (running.checking) {
            return "Checking backup…";
          }

          if (running.sent === 0) {
            return "Copying the database…";
          }

          return (
            formatBytes(running.sent) + (folder ? " saved to the folder" : " saved to the bucket")
          );
        };

        return h.div.key(key).children(
          SettingsRow(h, {
            title,
            description: h.span.class("block wrap-anywhere").children(
              h.span.class("block").children(description),
              h.span
                .attr("role", "status")
                .class("block mt-1 text-ink")
                .children(
                  running
                    ? runningText()
                    : finished
                      ? h.span.children(
                          "Saved ",
                          RelativeTime(h, { key: key + "-saved", props: { at: finished.at } }),
                          " · " + formatBytes(finished.bytes),
                        )
                      : "No backups yet",
                ),
              checked &&
                h.span
                  .class("block")
                  .children(
                    "Checked ",
                    RelativeTime(h, { key: key + "-checked", props: { at: checked.at } }),
                  ),
            ),
            control: h.div.class("flex flex-wrap gap-2").children(
              Button(h, {
                onPress: Message.PressedBackUp({ folder }),
                disabled: running !== null,
                focusableWhenDisabled: true,
              }).children(failed && !running ? "Try again" : "Back up now"),
              Button(h, {
                onPress: folder ? Message.ManageFolder() : Message.ManageBucket(),
              }).children("Manage"),
            ),
          }),
          failed &&
            !running &&
            h.div
              .class("flex gap-3 bg-danger-soft px-5 py-3 max-xs:px-3 text-sm")
              .children(
                Icon(h, TriangleAlert, "mt-0.5 shrink-0 text-danger"),
                h.div
                  .class("min-w-0 wrap-anywhere")
                  .children(
                    h.p
                      .class("font-medium text-danger")
                      .children(folder ? "Folder backup failed" : "Bucket backup failed"),
                    h.p.class("mt-0.5").children(failed.reason),
                  ),
              ),
        );
      };

      const drive =
        dialog === "Folder"
          ? mounted?.drive
          : inspection._tag === "Found"
            ? inspection.drive
            : null;

      return h.div.children(
        SettingsSection(h, {
          title: "Destinations",
          status: h.div
            .class("flex items-center text-sm text-ink-muted")
            .children(next && "Next backup " + nextFormat.format(DateTime.toDate(next))),
          children: [
            settings
              ? row(
                  false,
                  "Bucket",
                  [settings.bucket, settings.folder].filter(Boolean).join("/") +
                    " at " +
                    new URL(settings.endpoint).host,
                  status,
                )
              : SettingsRow(h, {
                  title: "Bucket",
                  description: "Private S3-compatible storage",
                  control: Button(h, { onPress: Message.ManageBucket() }).children("Add bucket"),
                }),
            mounted
              ? row(true, "Mounted folder", "/backups", mounted)
              : SettingsRow(h, {
                  title: "Mounted folder",
                  description: "A drive or NAS at /backups",
                  control: Button(h, { onPress: Message.Inspect() }).children("Add folder"),
                }),
          ],
        }),
        h.div
          .class("mt-3 flex justify-between px-1 text-sm")
          .children(
            guideLink(h, "Restore guide", "backups.md#restore"),
            dialog === null && SaveStatus(h, { state: request }),
          ),
        dialog === "Bucket" &&
          BucketForm(h, {
            key: "bucket",
            props: { saved: settings, part: "Bucket", policy: schedule(status) },
            onEmit: { Done: () => Message.Closed(), Disable: () => Message.DisableBucket() },
          }),
        dialog === "TurnOff" &&
          TurnOffBackups(h, {
            key: "turn-off",
            props: {},
            onEmit: { Closed: () => Message.Closed() },
          }),
        (dialog === "Folder" || dialog === "Inspect") &&
          Dialog(h, {
            key: "folder",
            title: dialog === "Folder" ? "Manage folder" : mounted ? "Change drive" : "Add folder",
            open: true,
            onClose: Message.Closed(),
            dismissible: !saving,
            content: [
              h.div.class("space-y-4 text-sm").children(
                drive
                  ? h.div
                      .class("space-y-1")
                      .children(
                        h.p.class("font-medium").children("/backups · " + drive.type),
                        h.p
                          .class("text-ink-muted wrap-anywhere")
                          .children("Drive ID " + drive.volume),
                        dialog === "Folder" &&
                          h.p.class("pt-2").children("Existing backups stay on the drive."),
                        !settings &&
                          !mounted &&
                          h.p
                            .class("pt-2")
                            .children("Every day at 03:00 · " + schedule(status).timeZone),
                      )
                  : inspection._tag === "Missing"
                    ? h.div
                        .class("space-y-2")
                        .children(
                          h.p.class("font-medium").children("Backup folder unavailable"),
                          h.p(inspection.message),
                          guideLink(h, "Connect a drive", "backups.md#mounted-folder"),
                        )
                    : h.p.attr("role", "status").children("Checking /backups…"),
                SaveStatus(h, { state: request }),
                h.div.class("flex flex-wrap justify-end gap-2").children(
                  dialog === "Folder" &&
                    Button(h, {
                      tone: "danger",
                      disabled: saving,
                      onPress: Message.Save({ drive: null }),
                    }).children("Turn off folder"),
                  dialog === "Folder" &&
                    Button(h, { onPress: Message.Inspect(), disabled: saving }).children(
                      "Change drive",
                    ),
                  dialog === "Inspect" &&
                    drive &&
                    Button(h, {
                      tone: "primary",
                      onPress: Message.Save({ drive }),
                      disabled: saving,
                    }).children("Save and back up now"),
                  dialog === "Inspect" &&
                    !drive &&
                    inspection._tag === "Missing" &&
                    Button(h, { onPress: Message.Inspect() }).children("Try again"),
                ),
              ),
            ],
          }),
      );
    },
  })
  .pipe(
    Component.provide(RequestBackup.layer),
    Component.provide(InspectDrive.layer),
    Component.provide(SaveFolder.layer),
  );
