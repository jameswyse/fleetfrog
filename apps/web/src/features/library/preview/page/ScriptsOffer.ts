import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { PreferencesService } from "#/features/preferences/PreferencesService.ts";
import { Button } from "#/ui/Button.ts";
import { save, SaveState } from "#/ui/SaveState.ts";

import { OpenPage } from "./OpenPage.ts";
import { scriptsNote, scriptsNoteId } from "./scriptsNote.ts";

const Message = UiSchema.TaggedEnum({
  EnabledScripts: {},
  FinishedSave: { state: SaveState },
});

class EnableScripts extends Command.Service<EnableScripts>()("Library/enableScripts", {
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      PreferencesService,
      ({ change }) =>
        () =>
          save(change({ libraryScripts: true }).pipe(Effect.tap(OpenPage.invalidate()))).pipe(
            Effect.map((state) => Message.FinishedSave({ state })),
          ),
    ),
  );
}

const offer =
  "Scripts are off in your Library. With them on, a page can send its files and what you tick or type to other sites.";

export const ScriptsOffer = Html.component({
  name: "ScriptsOffer",
  props: Schema.Struct({ source: Schema.String }),
  model: SaveState,
  message: Message,
  queries: { page: { query: OpenPage, args: ({ props: { source } }) => ({ source }) } },
})
  .make({
    init: () => SaveState.Idle(),
    update: {
      EnabledScripts: ($) => $.set(SaveState.Saving()).run(EnableScripts.make({})),
      FinishedSave: (_, { state }) => state,
    },
    view: (h, state) => {
      const { page } = h.queries;

      const isOff =
        AsyncResult.isSuccess(page) && page.value._tag === "Page" && page.value.scripts === "off";

      if (!isOff) {
        return h.text("");
      }

      return scriptsNote(
        h,
        state._tag === "Failed" ? `${state.message} ${offer}` : offer,
        Button(h, {
          size: "compact",
          disabled: state._tag === "Saving",
          focusableWhenDisabled: true,
          onPress: Message.EnabledScripts(),
        })
          .attr("aria-describedby", scriptsNoteId)
          .children("Enable scripts"),
      );
    },
  })
  .pipe(Component.provide([OpenPage.layer, EnableScripts.layer]));
