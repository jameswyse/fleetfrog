import { Array, Effect, Option, Redacted, Schema, Stream, Struct } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { timeOfDay } from "#/ui/dateFormats.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { Select } from "#/ui/Select.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";
import { TextField } from "#/ui/TextField.ts";
import {
  BackupPolicy,
  BackupFrequency,
  BackupInput,
  BackupRetention,
  backupsKept,
  BackupSummary,
  weekdays,
} from "@fleetfrog/protocol/domain/backup";

import { describeRetention } from "./describeRetention.ts";

type Period = keyof typeof backupsKept;

const outsideRange = (period: Period) =>
  `Enter ${backupsKept[period].minimum} to ${backupsKept[period].maximum}.`;

const problems = {
  endpoint: "Enter an address such as https://s3.example.com, with nothing after the host or port.",
  region: "Enter a region. If your storage doesn't use them, us-east-1 usually works.",
  bucket: "Enter the bucket's name.",
  folder:
    "Use letters, numbers, dots, dashes and underscores, with a slash between folders and none at the start or end.",
  accessKeyId: "Enter the access key ID.",
  secretAccessKey: "Enter the secret access key.",
  keep: outsideRange("keep"),
  keepDaily: outsideRange("keepDaily"),
  keepWeekly: outsideRange("keepWeekly"),
  keepMonthly: outsideRange("keepMonthly"),
  keepYearly: outsideRange("keepYearly"),
} as const;

const Typed = Schema.Literals(Struct.keys(problems));
type Typed = typeof Typed.Type;

const Changed = Schema.Literals([...Typed.literals, "every"]);

const refs = {
  endpoint: Html.ref("Endpoint", "input"),
  region: Html.ref("Region", "input"),
  bucket: Html.ref("Bucket", "input"),
  folder: Html.ref("Folder", "input"),
  accessKeyId: Html.ref("AccessKeyId", "input"),
  secretAccessKey: Html.ref("SecretAccessKey", "input"),
  keep: Html.ref("Keep", "input"),
  keepDaily: Html.ref("KeepDaily", "input"),
  keepWeekly: Html.ref("KeepWeekly", "input"),
  keepMonthly: Html.ref("KeepMonthly", "input"),
  keepYearly: Html.ref("KeepYearly", "input"),
};

const Settings = Schema.Struct({
  ...BackupInput.fields,
  secretAccessKey: Schema.NullOr(Schema.Redacted(BackupInput.fields.secretAccessKey.members[0])),
});

const Events = UiSchema.TaggedEnum({ Done: {}, Disable: {} });

const Message = UiSchema.TaggedEnum({
  Typed: { field: Changed, value: Schema.String },
  Refused: { fields: Schema.NonEmptyArray(Typed) },
  Scheduled: { policy: BackupPolicy },
  Submitted: { settings: Settings },
  Finished: { state: SaveState },

  Closed: {},
  Disable: {},
});

const hours = Array.makeBy(24, (hour) => ({
  hour,
  label: timeOfDay.format(new Date(2026, 0, 1, hour)),
}));

const frequencies = [
  { every: "6 hours", label: "Every 6 hours" },
  { every: "12 hours", label: "Every 12 hours" },
  { every: "day", label: "Every day" },
  ...weekdays.map((every) => ({ every, label: `Every ${every}` })),
] as const;

const periods = [
  { period: "keep", label: "Latest" },
  { period: "keepDaily", label: "Daily" },
  { period: "keepWeekly", label: "Weekly" },
  { period: "keepMonthly", label: "Monthly" },
  { period: "keepYearly", label: "Yearly" },
] as const;

const initial = {
  endpoint: "",
  region: "us-east-1",
  bucket: "",
  folder: null,
  accessKeyId: "",
  every: "day",
  hour: 3,
  keep: 3,
  keepDaily: 7,
  keepWeekly: 4,
  keepMonthly: 6,
  keepYearly: 0,
};

const accepts = (field: Typed, value: unknown) =>
  Option.isSome(Schema.decodeUnknownOption(BackupInput.fields[field])(value));

const PlannedBackups = Schema.Struct({ every: BackupFrequency, ...BackupRetention.fields });

export const defaultPolicy = (): BackupPolicy => ({
  ...Struct.pick(initial, Struct.keys(BackupRetention.fields)),
  hour: initial.hour,
  every: "day",
  timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
});

function scheduleZone(saved: BackupPolicy | null) {
  return saved?.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

const numberTyped = (typed: string | undefined, saved: number) => {
  if (typed === undefined) {
    return saved;
  }

  return typed.trim() === "" ? Number.NaN : Number(typed);
};

function submit(
  { fields }: Html.SubmitPayload,
  saved: BackupSummary | null,
  part: "Schedule" | "Bucket",
  policy?: BackupPolicy,
) {
  const secret = fields.secretAccessKey ?? "";
  const current = saved ?? { ...initial, ...policy };

  const input = {
    endpoint: fields.endpoint ?? current.endpoint,
    region: fields.region ?? current.region,
    bucket: fields.bucket ?? current.bucket,
    accessKeyId: fields.accessKeyId ?? current.accessKeyId,
    folder: (fields.folder ?? current.folder)?.trim() || null,
    secretAccessKey: secret === "" && saved !== null ? null : secret,
    every: fields.every ?? current.every,
    hour: Number(fields.hour ?? current.hour),
    timeZone: scheduleZone(saved ?? policy ?? null),
    keep: numberTyped(fields.keep, current.keep),
    keepDaily: numberTyped(fields.keepDaily, current.keepDaily),
    keepWeekly: numberTyped(fields.keepWeekly, current.keepWeekly),
    keepMonthly: numberTyped(fields.keepMonthly, current.keepMonthly),
    keepYearly: numberTyped(fields.keepYearly, current.keepYearly),
  };

  if (part === "Schedule") {
    const planned = Schema.decodeUnknownOption(BackupPolicy)(input);

    if (Option.isSome(planned)) {
      return Message.Scheduled({ policy: planned.value });
    }

    const invalid = periods.flatMap(({ period }) =>
      accepts(period, input[period]) ? [] : [period],
    );

    return Array.isArrayNonEmpty(invalid) ? Message.Refused({ fields: invalid }) : undefined;
  }

  const decoded = Schema.decodeUnknownOption(BackupInput)(input);

  if (Option.isSome(decoded)) {
    const { secretAccessKey, ...settings } = decoded.value;

    return Message.Submitted({
      settings: {
        ...settings,
        secretAccessKey: secretAccessKey === null ? null : Redacted.make(secretAccessKey),
      },
    });
  }

  const wrong = Typed.literals.filter((field) => !accepts(field, input[field]));

  return Array.isArrayNonEmpty(wrong) ? Message.Refused({ fields: wrong }) : undefined;
}

export class SaveBucket extends Command.Service<SaveBucket>()("web/SaveBucket", {
  args: { settings: Settings },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ settings: { secretAccessKey, ...settings } }) =>
          save(
            hub.write((client) =>
              client.SetBackups({
                preserveSchedule: true,
                settings: {
                  ...settings,
                  secretAccessKey:
                    secretAccessKey === null ? null : Redacted.value(secretAccessKey),
                },
              }),
            ),
          ),
    ),
  );
}

export class SaveSchedule extends Command.Service<SaveSchedule>()("web/SaveSchedule", {
  args: { policy: BackupPolicy },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ policy }) =>
          save(hub.write((client) => client.SetBackupSchedule({ policy }))),
    ),
  );
}

export const ClearSecret = Mount.make(
  "web/ClearBucketSecret",
  { args: { saves: Schema.Int } },
  (input: HTMLInputElement, _, changes) =>
    Stream.runForEach(changes, () =>
      Effect.sync(() => {
        input.value = "";
      }),
    ).pipe(Effect.as(Component.noop)),
);

export const BucketForm = Html.component({
  name: "BucketForm",
  props: Schema.Struct({
    saved: Schema.NullOr(BackupSummary),
    policy: Schema.optionalKey(BackupPolicy),
    part: Schema.Literals(["Bucket", "Schedule"]),
  }),
  model: Schema.Struct({
    draft: Schema.Record(Changed, Schema.optionalKey(Schema.String)),
    refused: Schema.Array(Typed),
    state: SaveState,
    saves: Schema.Int,
  }),
  message: Message,
  events: Events,
})
  .make({
    init: () => ({ draft: {}, refused: [], state: SaveState.Idle(), saves: 0 }),
    update: {
      Closed: ($) => $.emit(Events.Done()),
      Typed: ($, { field, value }) => $.evolve({ draft: { ...$.model.draft, [field]: value } }),
      Refused: ($, { fields }) =>
        $.evolve({ refused: fields, state: SaveState.Idle() }).run(
          HtmlCommand.focus(refs[fields[0]], () => Component.noop),
        ),
      Disable: ($) => $.emit(Events.Disable()),
      Scheduled: ($, { policy }) =>
        $.evolve({ refused: [], state: SaveState.Saving() }).run(
          SaveSchedule.make({ policy }).pipe(Command.map((state) => Message.Finished({ state }))),
        ),
      Submitted: ($, { settings }) =>
        $.model.state._tag === "Saving"
          ? $.model
          : $.evolve({ refused: [], state: SaveState.Saving() }).run(
              SaveBucket.make({ settings }).pipe(
                Command.map((state) => Message.Finished({ state })),
              ),
            ),
      Finished: ($, { state }) =>
        state._tag === "Saved"
          ? $.evolve({ state, draft: {}, saves: $.model.saves + 1 }).emit(Events.Done())
          : $.evolve({ state }),
    },
    view: (h, { draft, refused, state, saves }) => {
      const { saved, part } = h.props;
      const saving = state._tag === "Saving";
      const current = saved ?? { ...initial, ...h.props.policy };

      const input = (field: Typed) =>
        h.input.ref(refs[field]).attrs({
          autocomplete: "off",
          autocapitalize: "none",
          spellcheck: "false",
          readonly: saving ? "" : undefined,
        });

      const error = (field: Typed) => (refused.includes(field) ? problems[field] : undefined);

      const text = (field: Exclude<Typed, "secretAccessKey">) => ({
        name: field,
        value: draft[field] ?? String(current[field] ?? ""),
        onUpdate: (value: string) => Message.Typed({ field, value }),
        error: error(field),
      });

      const every = draft.every ?? current.every;

      const planned = Schema.decodeUnknownOption(PlannedBackups)({
        every,
        ...Object.fromEntries(
          periods.map(({ period }) => [period, numberTyped(draft[period], current[period])]),
        ),
      });

      const bucketFields = h.div.class("space-y-4").children(
        h.p
          .class("text-sm text-ink-muted")
          .children("Use a private S3-compatible bucket. Backups contain sensitive data."),
        h.div.class("grid grid-cols-1 gap-4 sm:grid-cols-2").children(
          TextField(h, {
            ...text("endpoint"),
            label: "Endpoint",
            element: input("endpoint").attrs({
              type: "url",
              placeholder: "https://s3.example.com",
            }),
          }),
          TextField(h, {
            ...text("region"),
            label: "Region",
            element: input("region"),
          }),
          TextField(h, {
            ...text("bucket"),
            label: "Bucket",
            element: input("bucket"),
          }),
          TextField(h, {
            ...text("folder"),
            label: "Folder (optional)",
            element: input("folder"),
          }),
          TextField(h, {
            ...text("accessKeyId"),
            label: "Access key ID",
            element: input("accessKeyId"),
          }),
          TextField(h, {
            name: "secretAccessKey",
            label: "Secret access key",
            error: error("secretAccessKey"),
            element: input("secretAccessKey")
              .onMount(ClearSecret({ saves }))
              .attrs({ type: "password", placeholder: saved === null ? "" : "Saved" }),
            hint: saved === null ? undefined : "Leave blank to keep the saved key.",
          }),
        ),
      );

      const saveBucketLabel = saving
        ? "Checking the bucket…"
        : saved === null
          ? "Save and back up now"
          : "Save";

      const form = h.form
        .attrs({ novalidate: "", method: "post" })
        .class("space-y-8")
        .on("submit", (payload) => submit(payload, saved, part, h.props.policy))
        .children(
          part === "Bucket" && bucketFields,
          part === "Schedule" &&
            SettingsSection(h, {
              title: "Schedule",
              children: [
                h.div.class("space-y-4 px-5 py-4 max-xs:px-3").children(
                  h.div.class("grid grid-cols-1 gap-4 sm:grid-cols-2").children(
                    h.div.class("space-y-1.5").children(
                      h.label
                        .attr("for", "backup-every")
                        .class("block text-sm font-medium")
                        .children("Back up"),
                      Select(h, {
                        tone: "soft",
                        element: h.select
                          .key(current.every)
                          .attrs({ id: "backup-every", name: "every" })
                          .on("change", ({ value }) => Message.Typed({ field: "every", value })),
                        children: frequencies.map(({ every: value, label }) =>
                          h.option
                            .key(value)
                            .attrs({ value, selected: value === every ? "" : undefined })
                            .children(label),
                        ),
                      }),
                    ),
                    h.div.class("space-y-1.5").children(
                      h.label
                        .attr("for", "backup-hour")
                        .class("block text-sm font-medium")
                        .children("Time"),
                      Select(h, {
                        tone: "soft",
                        element: h.select.key(String(current.hour)).attrs({
                          id: "backup-hour",
                          name: "hour",
                          "aria-describedby": "backup-hour-zone",
                        }),
                        children: hours.map(({ hour, label }) =>
                          h.option
                            .key(String(hour))
                            .attrs({
                              value: String(hour),
                              selected: hour === current.hour ? "" : undefined,
                            })
                            .children(label),
                        ),
                      }),
                      h.p
                        .attr("id", "backup-hour-zone")
                        .class("text-sm text-ink-muted max-xs:wrap-break-word")
                        .children(
                          `${scheduleZone(saved ?? h.props.policy ?? null).replaceAll("_", " ")} time`,
                        ),
                    ),
                  ),
                  h.fieldset
                    .attr("aria-describedby", "backups-kept")
                    .class("min-w-0")
                    .children(
                      h.legend.class("text-sm font-medium").children("Backups to keep"),
                      h.div.class("mt-1.5 grid grid-cols-3 gap-3 sm:grid-cols-5").children(
                        periods.map(({ period, label }) =>
                          TextField(h, {
                            ...text(period),
                            label,
                            element: input(period).attrs({
                              type: "number",
                              inputmode: "numeric",
                              min: String(backupsKept[period].minimum),
                              max: String(backupsKept[period].maximum),
                            }),
                          }),
                        ),
                      ),
                      h.p
                        .attr("id", "backups-kept")
                        .class("mt-3 min-h-10 text-sm text-ink-muted sm:min-h-5")
                        .children(Option.isSome(planned) && describeRetention(planned.value)),
                    ),
                ),
              ],
            }),
          h.div.class("flex flex-wrap items-center justify-between gap-3").children(
            part === "Bucket" &&
              saved !== null &&
              Button(h, { tone: "danger", onPress: Message.Disable(), disabled: saving }).children(
                "Turn off bucket",
              ),
            SaveStatus(h, { state: saving ? SaveState.Idle() : state }),
            Button(h, {
              tone: "primary",
              type: "submit",
              disabled: saving,
              focusableWhenDisabled: true,
              className: "ms-auto",
            }).children(part === "Schedule" ? "Save schedule" : saveBucketLabel),
          ),
        );

      return part === "Bucket"
        ? Dialog(h, {
            key: "dialog",
            title: saved ? "Manage bucket" : "Add bucket",
            open: true,
            onClose: Message.Closed(),
            dismissible: !saving,
            content: [form],
          })
        : form;
    },
  })
  .pipe(Component.provide(SaveBucket.layer), Component.provide(SaveSchedule.layer));
