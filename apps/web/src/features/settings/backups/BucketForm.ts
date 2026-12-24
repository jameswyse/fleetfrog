import { Array, Effect, Option, Redacted, Schema, Stream, Struct } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { timeOfDay } from "#/ui/dateFormats.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { Select } from "#/ui/Select.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";
import { TextField } from "#/ui/TextField.ts";
import { BackupInput, backupsKept, BackupSummary } from "@fleetfrog/protocol/domain/backup";

const problems = {
  endpoint: "Enter an address such as https://s3.example.com, with nothing after the host or port.",
  region: "Enter a region. If your storage doesn't use them, us-east-1 usually works.",
  bucket: "Enter the bucket's name.",
  folder:
    "Use letters, numbers, dots, dashes and underscores, with a slash between folders and none at the start or end.",
  accessKeyId: "Enter the access key ID.",
  secretAccessKey: "Enter the secret access key.",
  keep: `Enter a whole number from ${backupsKept.fewest} to ${backupsKept.most}.`,
} as const;

const Typed = Schema.Literals(Struct.keys(problems));
type Typed = typeof Typed.Type;

const refs = {
  endpoint: Html.ref("Endpoint", "input"),
  region: Html.ref("Region", "input"),
  bucket: Html.ref("Bucket", "input"),
  folder: Html.ref("Folder", "input"),
  accessKeyId: Html.ref("AccessKeyId", "input"),
  secretAccessKey: Html.ref("SecretAccessKey", "input"),
  keep: Html.ref("Keep", "input"),
};

const Settings = Schema.Struct({
  ...BackupInput.fields,
  secretAccessKey: Schema.NullOr(Schema.Redacted(BackupInput.fields.secretAccessKey.members[0])),
});

const Message = UiSchema.TaggedEnum({
  Typed: { field: Typed, value: Schema.String },
  Refused: { fields: Schema.NonEmptyArray(Typed) },
  Submitted: { settings: Settings },
  Finished: { state: SaveState },
});

const hours = Array.makeBy(24, (hour) => ({
  hour,
  label: timeOfDay.format(new Date(2026, 0, 1, hour)),
}));

const initial = { region: "us-east-1", hour: 3, keep: 7 };

const accepts = (field: Typed, value: unknown) =>
  Option.isSome(Schema.decodeUnknownOption(BackupInput.fields[field])(value));

function scheduleZone(saved: BackupSummary | null) {
  return saved?.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function submit({ fields }: Html.SubmitPayload, saved: BackupSummary | null) {
  const secret = fields.secretAccessKey ?? "";

  const input = {
    endpoint: fields.endpoint ?? "",
    region: fields.region ?? "",
    bucket: fields.bucket ?? "",
    accessKeyId: fields.accessKeyId ?? "",
    folder: fields.folder?.trim() || null,
    secretAccessKey: secret === "" && saved !== null ? null : secret,
    hour: Number(fields.hour),
    timeZone: scheduleZone(saved),
    keep: Number(fields.keep),
  };

  const decoded = Schema.decodeOption(BackupInput)(input);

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
  props: Schema.Struct({ saved: Schema.NullOr(BackupSummary) }),
  model: Schema.Struct({
    draft: Schema.Record(Typed, Schema.optionalKey(Schema.String)),
    refused: Schema.Array(Typed),
    state: SaveState,
    saves: Schema.Int,
  }),
  message: Message,
})
  .make({
    init: () => ({ draft: {}, refused: [], state: SaveState.Idle(), saves: 0 }),
    update: {
      Typed: ($, { field, value }) => $.evolve({ draft: { ...$.model.draft, [field]: value } }),
      Refused: ($, { fields }) =>
        $.evolve({ refused: fields, state: SaveState.Idle() }).run(
          HtmlCommand.focus(refs[fields[0]], () => Component.noop),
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
          ? $.evolve({ state, draft: {}, saves: $.model.saves + 1 })
          : $.evolve({ state }),
    },
    view: (h, { draft, refused, state, saves }) => {
      const { saved } = h.props;
      const saving = state._tag === "Saving";
      const current = { ...initial, ...saved };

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

      return h.form
        .attrs({ novalidate: "", method: "post" })
        .class("space-y-8")
        .on("submit", (payload) => submit(payload, saved))
        .children(
          SettingsSection(h, {
            title: "Bucket",
            children: [
              h.div.class("space-y-4 px-5 py-4").children(
                h.div
                  .class("space-y-2 text-sm text-ink-muted")
                  .children(
                    h.p(
                      "The hub saves a full backup to this bucket every day. Any S3-compatible storage works.",
                    ),
                    h.p(
                      "Whoever can read the bucket can read everything in FleetFrog, including everyone's sign-ins, sessions and files.",
                    ),
                  ),
                h.div.class("grid gap-4 sm:grid-cols-2").children(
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
                    hint:
                      saved === null
                        ? undefined
                        : "Leave blank to keep the saved one, unless you change the endpoint or access key ID.",
                  }),
                ),
              ),
            ],
          }),
          SettingsSection(h, {
            title: "Schedule",
            children: [
              h.div.class("grid gap-4 px-5 py-4 sm:grid-cols-2").children(
                h.div.class("space-y-1.5").children(
                  h.label
                    .attr("for", "backup-hour")
                    .class("block text-sm font-medium")
                    .children("Every day at"),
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
                    .class("text-sm text-ink-muted")
                    .children(`${scheduleZone(saved).replaceAll("_", " ")} time`),
                ),
                TextField(h, {
                  ...text("keep"),
                  label: "Backups to keep",
                  element: input("keep").attrs({
                    type: "number",
                    inputmode: "numeric",
                    min: String(backupsKept.fewest),
                    max: String(backupsKept.most),
                  }),
                  hint: "After each new backup, the hub deletes its oldest ones above this number.",
                }),
              ),
            ],
          }),
          h.div.class("flex flex-wrap items-center justify-between gap-3").children(
            SaveStatus(h, { state: saving ? SaveState.Idle() : state }),
            Button(h, {
              tone: "primary",
              type: "submit",
              disabled: saving,
              className: "ms-auto",
            }).children(
              saving ? "Checking the bucket…" : saved === null ? "Save and back up now" : "Save",
            ),
          ),
        );
    },
  })
  .pipe(Component.provide(SaveBucket.layer));
