import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlFiles } from "effect/ui/html";

import { Hub, WriteRejected } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { ProviderIcon } from "@fleetfrog/protocol/domain/user";

import { providerClass, ProviderButtonContent } from "../../account/ProviderButton.ts";
import { saveFailure, SaveState, SaveStatus } from "../SaveState.ts";
import { SettingsSection } from "../SettingsSection.ts";

const maximumIconBytes = 256 * 1024;
const IconFile = Schema.NullOr(Schema.instanceOf(File));
const picker = Html.ref("ProviderIcon", "input");

const Message = UiSchema.TaggedEnum({
  RequestedUpload: {},
  SelectedIcon: { file: IconFile },
  FinishedSave: { state: SaveState },
});

class SaveIcon extends Command.Service<SaveIcon>()("web/SaveIcon", {
  args: { file: IconFile },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => ({ file }) => {
      if (file !== null && file.size > maximumIconBytes) {
        return Effect.succeed(
          SaveState.Failed({ message: "Not saved. Choose an image under 256 KB." }),
        );
      }

      return hub
        .write((client) =>
          Effect.gen(function* () {
            const icon =
              file === null
                ? null
                : yield* HtmlFiles.readAsBytes(file).pipe(
                    Effect.mapError((error) => new WriteRejected(error)),
                  );

            return yield* client.SetProviderIcon({ icon });
          }),
        )
        .pipe(
          Effect.match({
            onSuccess: () => SaveState.Saved(),
            onFailure: (error) =>
              error._tag === "WriteRejected"
                ? SaveState.Failed({ message: "Not saved. Couldn't read that image. Try again." })
                : saveFailure(error),
          }),
        );
    }),
  );
}

export const ButtonSection = Html.component({
  name: "ButtonSection",
  props: Schema.Struct({ icon: Schema.NullOr(ProviderIcon), name: Schema.String }),
  model: SaveState,
  message: Message,
  restore: false,
})
  .make({
    init: () => SaveState.Idle(),
    update: {
      RequestedUpload: ($) => $.run(HtmlCommand.showPicker(picker, () => Component.noop)),
      SelectedIcon: ($, { file }) =>
        $.set(SaveState.Saving()).run(
          Command.map(SaveIcon.make({ file }), (state) => Message.FinishedSave({ state })),
        ),
      FinishedSave: (_, { state }) => state,
    },
    view: (h, state) => {
      const { icon, name } = h.props;
      const uploaded = icon?.source === "uploaded";
      const saving = state._tag === "Saving";

      return SettingsSection(h, {
        title: "Sign-in button",
        status: SaveStatus(h, { state }),
        children: [
          h.div.class("flex flex-wrap items-center gap-x-6 gap-y-4 px-5 py-4").children(
            h.div
              .attr("aria-hidden", "true")
              .class(providerClass + " pointer-events-none max-w-72")
              .children(ProviderButtonContent(h, { name, icon: icon?.id ?? null })),
            h.div.class("min-w-0 flex-1 basis-64 space-y-3").children(
              h.p
                .class("text-sm text-ink-muted")
                .children(
                  uploaded
                    ? "Showing the icon you uploaded."
                    : "Showing the icon from your provider's website, fetched when you save.",
                ),
              h.div.class("flex flex-wrap gap-3").children(
                h.input
                  .ref(picker)
                  .attrs({
                    type: "file",
                    accept: "image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/x-icon",
                    tabindex: "-1",
                    "aria-hidden": "true",
                  })
                  .class("sr-only")
                  .value("")
                  .on(
                    "change",
                    ({ files }) => files[0] && Message.SelectedIcon({ file: files[0] }),
                  ),
                Button(h, { disabled: saving, onPress: Message.RequestedUpload() }).children(
                  "Upload an icon…",
                ),
                uploaded &&
                  Button(h, {
                    tone: "quiet",
                    disabled: saving,
                    onPress: Message.SelectedIcon({ file: null }),
                  }).children("Use the provider's icon"),
              ),
            ),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide(SaveIcon.layer));
