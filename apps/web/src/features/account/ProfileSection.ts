import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub, WriteRejected } from "#/rpc/Hub.ts";
import { SessionService } from "#/rpc/SessionService.ts";
import { Avatar } from "#/ui/Avatar.ts";
import { Button } from "#/ui/Button.ts";
import { resizeImage } from "#/ui/resizeImage.ts";
import { User } from "@fleetfrog/protocol/domain/user";

import { saveFailure, SaveStatus, SaveState } from "../settings/SaveState.ts";
import { SettingsSection, SettingsRow } from "../settings/SettingsSection.ts";

const PictureFile = Schema.NullOr(Schema.instanceOf(File));

const Change = Schema.TaggedUnion({
  Name: { displayName: Schema.String },
  Picture: { file: PictureFile },
});

const Message = UiSchema.TaggedEnum({
  EditedName: { name: Schema.String },
  PressedEnter: {},
  LeftName: {},
  RequestedUpload: {},
  SelectedPicture: { file: PictureFile },
  FinishedSave: { state: SaveState },
});

const picker = Html.ref("Avatar", "input");
const nameInput = Html.ref("ProfileName", "input");

class SaveProfile extends Command.Service<SaveProfile>()("web/SaveProfile", {
  args: { change: Change },
  success: SaveState,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* Hub;
      const session = yield* SessionService;

      return ({ change }) =>
        hub
          .write((client) =>
            Effect.gen(function* () {
              if (change._tag === "Name") {
                return yield* client.UpdateProfile({ displayName: change.displayName });
              }

              const { file } = change;

              const avatar =
                file === null
                  ? null
                  : yield* Effect.tryPromise({
                      try: () => resizeImage(file, "cover"),
                      catch: () => new WriteRejected("UnreadableAvatar"),
                    });

              if (file !== null && avatar === null) {
                return yield* new WriteRejected("UnreadableAvatar");
              }

              return yield* client.SetAvatar({ avatar });
            }).pipe(Effect.flatMap(session.replaceUser)),
          )
          .pipe(
            Effect.match({
              onSuccess: () => SaveState.Saved(),
              onFailure: (error) =>
                error._tag === "WriteRejected"
                  ? SaveState.Failed({
                      message: "Not saved. That file isn't an image this browser can read.",
                    })
                  : saveFailure(error),
            }),
          );
    }),
  );
}

const submit = (change: typeof Change.Type) =>
  Command.map(SaveProfile.make({ change }), (state) => Message.FinishedSave({ state }));

export const ProfileSection = Html.component({
  name: "ProfileSection",
  props: Schema.Struct({ user: User }),
  model: Schema.Struct({ draft: Schema.NullOr(Schema.String), state: SaveState }),
  message: Message,
  restore: false,
})
  .make({
    init: () => ({ draft: null, state: SaveState.Idle() }),
    update: {
      EditedName: ($, { name }) => $.evolve({ draft: name }),
      PressedEnter: ($) => $.run(HtmlCommand.blur(nameInput, () => Component.noop)),
      LeftName: ($) => {
        const displayName = $.model.draft?.trim();

        if (!displayName || displayName === $.props.user.displayName) {
          return $.evolve({ draft: null });
        }

        return $.evolve({ state: SaveState.Saving(), draft: displayName }).run(
          submit({ _tag: "Name", displayName }),
        );
      },
      RequestedUpload: ($) => $.run(HtmlCommand.showPicker(picker, () => Component.noop)),
      SelectedPicture: ($, { file }) =>
        $.evolve({ state: SaveState.Saving() }).run(submit({ _tag: "Picture", file })),
      FinishedSave: ($, { state }) => $.evolve({ state, draft: null }),
    },
    view: (h, { draft, state }) => {
      const { user } = h.props;
      const saving = state._tag === "Saving";

      return SettingsSection(h, {
        title: "You",
        status: SaveStatus(h, { state }),
        children: [
          SettingsRow(h, {
            title: "Picture",
            control: h.div.class("flex flex-wrap items-center gap-3").children(
              Avatar(h, { key: "profile", props: { ...user, size: 48 } }),
              user.avatar._tag !== "Provider" &&
                h.input
                  .ref(picker)
                  .attrs({
                    type: "file",
                    accept: "image/png,image/jpeg,image/webp",
                    tabindex: "-1",
                    "aria-hidden": "true",
                  })
                  .class("sr-only")
                  .value("")
                  .on(
                    "change",
                    ({ files }) => files[0] && Message.SelectedPicture({ file: files[0] }),
                  ),
              user.avatar._tag !== "Provider" &&
                Button(h, { disabled: saving, onPress: Message.RequestedUpload() }).children(
                  user.avatar._tag === "Uploaded" ? "Change…" : "Upload…",
                ),
              user.avatar._tag === "Uploaded" &&
                Button(h, {
                  disabled: saving,
                  tone: "quiet",
                  onPress: Message.SelectedPicture({ file: null }),
                }).children("Remove"),
            ),
          }),
          SettingsRow(h, {
            title: "Name",
            ...(!user.displayNameFromProvider && { htmlFor: "profile-name" }),
            control: user.displayNameFromProvider
              ? h.p.class("text-sm").children(user.displayName)
              : h.input
                  .ref(nameInput)
                  .attrs({
                    id: "profile-name",
                    autocomplete: "name",
                    maxlength: "80",
                    readonly: saving ? "" : undefined,
                  })
                  .class(
                    "min-h-9 w-64 max-w-full rounded-md border border-line bg-canvas px-2.5 text-sm aria-invalid:border-danger",
                  )
                  .value(draft ?? user.displayName)
                  .on("input", ({ value }) => Message.EditedName({ name: value }))
                  .on("blur", () => (saving ? undefined : Message.LeftName()))
                  .on("keydown", ({ key, composing }) =>
                    key === "Enter" && !composing ? Message.PressedEnter() : undefined,
                  ),
          }),
          SettingsRow(h, {
            title: "Email",
            control: h.p.attr("data-personal", "").class("text-sm break-all").children(user.email),
          }),
          SettingsRow(h, {
            title: "Role",
            control: h.p.class("text-sm").children(user.role === "admin" ? "Admin" : "User"),
          }),
        ],
      });
    },
  })
  .pipe(Component.provide(SaveProfile.layer));
